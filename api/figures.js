// Reads a live Odoo 18 instance over its JSON-RPC API and returns the figures the page shows.
// No sample data: if Odoo is not configured or not reachable, this answers with the error and
// the page says so instead of showing numbers.

const PERIODS = { "30d": 30, "90d": 90, "180d": 180, year: 365 };

function config() {
  const { ODOO_URL, ODOO_DB, ODOO_LOGIN, ODOO_PASSWORD } = process.env;
  if (!ODOO_URL || !ODOO_DB || !ODOO_LOGIN || !ODOO_PASSWORD) return null;
  return { url: ODOO_URL.replace(/\/$/, ""), db: ODOO_DB, login: ODOO_LOGIN, password: ODOO_PASSWORD };
}

async function rpc(cfg, service, method, args, kwargs) {
  const body = { jsonrpc: "2.0", method: "call", params: { service, method, args } };
  if (kwargs) body.params.kwargs = kwargs;
  const response = await fetch(`${cfg.url}/jsonrpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Odoo answered HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) {
    const detail = data.error?.data?.message || data.error.message;
    throw new Error(String(detail).trim());
  }
  return data.result;
}

async function authenticate(cfg) {
  let uid;
  try {
    uid = await rpc(cfg, "common", "authenticate", [cfg.db, cfg.login, cfg.password, {}]);
  } catch (error) {
    if (!/user_agent_env|positional/.test(String(error.message))) throw error;
    uid = await rpc(cfg, "common", "authenticate", [cfg.db, cfg.login, cfg.password]);
  }
  if (!uid) throw new Error("Odoo refused the credentials");
  return uid;
}

function isoDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

export async function figures(period = "90d") {
  const cfg = config();
  if (!cfg) {
    const error = new Error("Odoo is not configured on this deployment (ODOO_URL, ODOO_DB, ODOO_LOGIN, ODOO_PASSWORD)");
    error.status = 503;
    throw error;
  }
  const uid = await authenticate(cfg);
  const call = (model, method, args, kwargs) =>
    rpc(cfg, "object", "execute_kw", [cfg.db, uid, cfg.password, model, method, args, kwargs || {}]);
  const start = isoDaysAgo(PERIODS[period] || 90);
  const today = new Date().toISOString().slice(0, 10);

  const invoices = await call("account.move", "search_read",
    [[["move_type", "=", "out_invoice"], ["state", "=", "posted"], ["invoice_date", ">=", start], ["invoice_date", "<=", today]]],
    { fields: ["amount_untaxed"] });

  const accounts = Object.fromEntries(
    (await call("account.account", "search_read", [[]], { fields: ["account_type"] }))
      .map((a) => [a.id, a.account_type]),
  );

  const lines = await call("account.move.line", "search_read",
    [[["parent_state", "=", "posted"], ["date", ">=", start], ["date", "<=", today]]],
    { fields: ["account_id", "balance"] });

  let revenue = 0;
  let cost = 0;
  for (const line of lines) {
    const type = accounts[line.account_id?.[0]];
    const balance = Number(line.balance) || 0;
    if (type === "income") revenue += -balance;
    else if (type === "expense" || type === "expense_direct_cost") cost += balance;
  }

  const overdueLines = await call("account.move.line", "search_read",
    [[["parent_state", "=", "posted"], ["account_id.account_type", "=", "asset_receivable"],
      ["date_maturity", "<", today], ["reconciled", "=", false]]],
    { fields: ["amount_residual", "date_maturity", "partner_id"] });
  const overdueTotal = overdueLines.reduce((sum, l) => sum + (Number(l.amount_residual) || 0), 0);
  const largest = overdueLines.sort((a, b) => b.amount_residual - a.amount_residual)[0];

  const orderpoints = await call("stock.warehouse.orderpoint", "search_read", [[]],
    { fields: ["product_id", "product_min_qty", "qty_on_hand"] });
  const below = orderpoints.filter((o) => Number(o.qty_on_hand) < Number(o.product_min_qty));

  const version = await rpc(cfg, "common", "version", []);

  return {
    source: "odoo",
    live: true,
    odoo_url: cfg.url,
    odoo_version: version.server_version,
    period,
    from: start,
    to: today,
    read_at: new Date().toISOString(),
    sales: { total: money(invoices.reduce((s, i) => s + Number(i.amount_untaxed || 0), 0)), invoices: invoices.length },
    profit: { revenue: money(revenue), cost: money(cost), profit: money(revenue - cost),
      margin_percent: revenue ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : 0 },
    overdue: { total: money(overdueTotal), invoices: overdueLines.length,
      largest: largest ? { partner: largest.partner_id?.[1] || "—", amount: money(largest.amount_residual) } : null },
    stock: { below_reorder: below.length,
      items: below.slice(0, 6).map((o) => ({ product: o.product_id?.[1] || "—",
        on_hand: Number(o.qty_on_hand), reorder: Number(o.product_min_qty) })) },
  };
}

export default async function handler(req, res) {
  const period = (req.query?.period || "90d").toString();
  try {
    const payload = await figures(period);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(payload);
  } catch (error) {
    res.setHeader("Cache-Control", "no-store");
    res.status(error.status || 502).json({ live: false, source: "odoo", error: String(error.message) });
  }
}
