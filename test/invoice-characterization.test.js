const assert = require('node:assert/strict');
const test = require('node:test');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');
const store = require('../lib/store');
const orderRouter = require('../routes/orders');

function mixedCart() {
  return [
    { id: 1, sku: 'RICE', name: 'Rice', hsn: '1006', price: 250, qty: 2 },
    { id: 2, sku: 'GHEE', name: 'Ghee', hsn: '0405', price: 100, qty: 1 }
  ];
}

function recordedMixedOrder() {
  return {
    id: 1001,
    date: '15/11/2021',
    customer: 'Walk-in',
    status: 'completed',
    items: mixedCart(),
    coupon: 'SAVE10',
    subtotal: 600,
    discount: 60,
    tax: 33.30,
    total: 573.30
  };
}

test('Checkout apportions a coupon before applying each HSN GST slab', () => {
  assert.deepEqual(pricing.computeTotals(mixedCart(), 'SAVE10'), {
    subtotal: 600,
    discount: 60,
    taxable: 540,
    tax: 33.30,
    cgst: 16.65,
    sgst: 16.65,
    total: 573.30,
    lines: [
      { id: 1, name: 'Rice', hsn: '1006', gstPercent: 5, gross: 500,
        discount: 50, taxable: 450, tax: 22.50, net: 472.50 },
      { id: 2, name: 'Ghee', hsn: '0405', gstPercent: 12, gross: 100,
        discount: 10, taxable: 90, tax: 10.80, net: 100.80 }
    ]
  });
});

test('CURRENT BEHAVIOUR: a placed order stores HSN without the GST rate used to bill it', (t) => {
  const db = {
    products: mixedCart().map((item) => ({ ...item, stock: 10 })),
    orders: [],
    nextOrderId: 1001
  };
  t.mock.method(store, 'read', () => db);
  const write = t.mock.method(store, 'write', () => {});

  let status;
  let saved;
  const req = {
    method: 'POST',
    url: '/orders',
    body: { items: [{ id: 1, qty: 2 }, { id: 2, qty: 1 }], coupon: ' save10 ' }
  };
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(body) {
      saved = body;
    }
  };

  orderRouter(req, res, (error) => {
    assert.ifError(error);
    assert.fail('Expected the router to create the order');
  });

  assert.equal(status, 201);
  assert.equal(write.mock.callCount(), 1);
  assert.strictEqual(write.mock.calls[0].arguments[0], db);
  assert.strictEqual(db.orders[0], saved);
  assert.deepEqual(saved.items, mixedCart());
  assert.equal(saved.coupon, 'SAVE10');
  assert.equal(saved.discount, 60);
  assert.equal(saved.tax, 33.30);
  assert.equal(saved.total, 573.30);
  assert.equal(invoice.computeInvoiceFigures(saved).total, 573.30);
});

test('Invoice rows retain their SKU, HSN, and gross amount while showing post-discount GST', () => {
  assert.deepEqual(invoice.computeInvoiceFigures(recordedMixedOrder()), {
    subtotal: 600,
    discount: 60,
    tax: 33.30,
    cgst: 16.65,
    sgst: 16.65,
    total: 573.30,
    rows: [
      { name: 'Rice', sku: 'RICE', hsn: '1006', qty: 2, price: 250,
        gstPercent: 5, line: 500, lineTax: 22.50 },
      { name: 'Ghee', sku: 'GHEE', hsn: '0405', qty: 1, price: 100,
        gstPercent: 12, line: 100, lineTax: 10.80 }
    ]
  });
});

test('Invoice applies the checkout cap on a percentage coupon', () => {
  const items = [{ ...mixedCart()[0], price: 2000, qty: 1 }];
  const checkout = pricing.computeTotals(items, 'SAVE10');
  const printed = invoice.computeInvoiceFigures({ items, coupon: 'SAVE10' });

  assert.equal(checkout.discount, 150);
  assert.equal(checkout.total, 1942.50);
  assert.equal(printed.discount, 150);
  assert.equal(printed.total, 1942.50);
});

test('Invoice and checkout interpret stored zero and fractional GST rates alike', () => {
  const items = [
    { ...mixedCart()[0], price: 100, qty: 1, gstRate: 0 },
    { ...mixedCart()[1], gstRate: 0.12 }
  ];

  assert.deepEqual(pricing.computeTotals(items).lines.map((line) => line.tax), [0, 12]);
  const printed = invoice.computeInvoiceFigures({ items });
  assert.deepEqual(printed.rows.map((line) => line.lineTax), [0, 12]);
  assert.equal(printed.tax, 12);
});

test('Printed GST total uses the same rounded line taxes as checkout', () => {
  const items = [
    { id: 1, name: 'Item A', price: 0.03, qty: 1 },
    { id: 2, name: 'Item B', price: 0.03, qty: 1 }
  ];
  const checkout = pricing.computeTotals(items);
  const printed = invoice.computeInvoiceFigures({ items });

  assert.equal(checkout.tax, 0.02);
  assert.equal(checkout.total, 0.08);
  assert.deepEqual(printed.rows.map((line) => line.lineTax), [0.01, 0.01]);
  assert.equal(printed.tax, 0.02);
  assert.equal(printed.total, 0.08);
});

test('The rendered invoice shows the billed amounts with no mismatch warning', () => {
  const html = invoice.render(recordedMixedOrder());

  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹33\.30/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹573\.30/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('The rendered invoice still warns when the stored total differs', () => {
  const html = invoice.render({ ...recordedMixedOrder(), total: 570 });

  assert.match(html, /Invoice computed total \(₹573\.30\) differs from Order Ledger recorded total \(₹570\.00\) by \+₹3\.30/);
});

test('Reconciliation compares recorded and printed amounts and skips cancelled orders', () => {
  const order = { ...recordedMixedOrder(), total: 570 };
  const report = reports.getGstReconciliation({
    orders: [order, { ...order, id: 1002, status: 'cancelled' }]
  });

  assert.deepEqual(report, {
    totalChecked: 1,
    mismatchCount: 1,
    totalDelta: 3.30,
    rows: [{
      orderId: 1001,
      date: '15/11/2021',
      customer: 'Walk-in',
      coupon: 'SAVE10',
      ledgerSubtotal: 600,
      ledgerDiscount: 60,
      ledgerTax: 33.30,
      ledgerTotal: 570,
      invoiceDiscount: 60,
      invoiceTax: 33.30,
      invoiceTotal: 573.30,
      delta: 3.30,
      matched: false
    }]
  });
});

test('CURRENT BEHAVIOUR: a GST-only mismatch appears in reconciliation without an invoice warning', () => {
  const order = {
    id: 1003,
    status: 'completed',
    items: [{ id: 1, name: 'Tea', hsn: '0902', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 17.99,
    total: 118
  };
  const matching = { ...order, id: 1004, tax: 18 };
  const report = reports.getGstReconciliation({ orders: [order, matching] });

  assert.equal(report.totalChecked, 2);
  assert.equal(report.mismatchCount, 1);
  assert.equal(report.totalDelta, 0);
  assert.equal(report.rows[0].delta, 0);
  assert.equal(report.rows[0].matched, false);
  assert.equal(report.rows[1].matched, true);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('Invoice matches the billed total, coupon discount, and mixed-rate GST breakdown', () => {
  const order = recordedMixedOrder();
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual({
    subtotal: figures.subtotal,
    discount: figures.discount,
    tax: figures.tax,
    cgst: figures.cgst,
    sgst: figures.sgst,
    total: figures.total,
    lines: figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax])
  }, {
    subtotal: 600,
    discount: 60,
    tax: 33.30,
    cgst: 16.65,
    sgst: 16.65,
    total: 573.30,
    lines: [[5, 22.50], [12, 10.80]]
  });
});
