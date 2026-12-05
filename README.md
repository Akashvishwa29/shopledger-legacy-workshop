# ShopLedger

ShopLedger is a small Node.js and Express application for a wholesale and retail shop. Staff use it to place orders, track stock, apply coupons, record payments and khata (store credit) settlements, and print GST invoices. The dashboard includes inventory and invoice reconciliation reports.

## Run locally

From the repository root, with Node.js and npm available:

```sh
npm install
npm start
```

Open [ShopLedger on port 3000](http://localhost:3000). Set the `PORT` environment variable to use another port. Press Ctrl+C in the server terminal to stop it. Setup and tests were verified with Node.js 24.

The app uses the bundled `data/db.json` as its database. Placing or cancelling an order and recording a settlement rewrite that file. To try those actions without changing your working data, run a separate copy of the project with its own data file and port. Use a trusted local environment because the app routes have no application-level authentication.

## Run tests

```sh
node --test
```

The invoice tests use in-memory fixtures and stub storage for the order-route test. They do not need a running server or access to `data/db.json`.

## Code map

| Path | Responsibility |
| --- | --- |
| [server.js](server.js) and [routes/](routes/) | Serve the UI, mount the JSON API, and expose printable invoices. |
| [public/](public/) | Point of sale, order register, khata, and audit screens. |
| [lib/pricing.js](lib/pricing.js), [lib/tax.js](lib/tax.js), [lib/coupons.js](lib/coupons.js), and [config.js](config.js) | Calculate discounts and GST using the configured HSN rates and coupon rules. |
| [lib/orders.js](lib/orders.js), [lib/inventory.js](lib/inventory.js), and [lib/ledger.js](lib/ledger.js) | Record and cancel sales, track stock, and manage customer credit and settlements. |
| [lib/invoice.js](lib/invoice.js) and [lib/reports.js](lib/reports.js) | Render invoices and compare computed figures with the stored order ledger. |
| [lib/store.js](lib/store.js) | Read and write the JSON database and maintain the recent audit log. |

## How an order is billed

1. The browser requests a cart estimate from `POST /api/pricing/preview`. The preview does not save the order.
2. `POST /api/orders` looks up catalog prices, checks stock and the coupon, and calculates GST on each discounted line. For khata orders it checks the customer account and credit limit.
3. The server deducts stock, saves the order and an audit entry, and returns the order ID and billed amounts.
4. `GET /orders/:id/invoice` renders printable HTML using the same pricing calculation as checkout. The invoice warns if the computed total differs from the recorded total.
