# Odoo live figures

A single page that reads a running Odoo 18 instance over JSON-RPC and shows its figures. It exists
so the integration can be checked by a stranger without trusting a screenshot.

- `api/figures.js` — serverless function: authenticates to Odoo, reads posted invoices, posted
  journal items, open receivables and reorder points, returns the figures.
- `public/index.html` — the page: states the instance it read, the Odoo version and the read time,
  and says plainly when Odoo is unreachable instead of showing numbers.

Configuration is environment only: `ODOO_URL`, `ODOO_DB`, `ODOO_LOGIN`, `ODOO_PASSWORD`. Without
them the function answers 503 and the page says Odoo is not configured.

Local check: `npm run dev` then open http://127.0.0.1:8099.
