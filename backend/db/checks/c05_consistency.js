"use strict";
// C05 concurrency consistency checks on the isolated local PG. Loopback only.
// 1) duplicate mock payment callbacks fired concurrently for the same payment
// 2) two runners claiming the same delivery task concurrently
// 3) last-stock inventory race: more concurrent orders than remaining tracked stock
// 4) ledger / inventory reconciliation after all of the above
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const { createPool } = require("../pool");
const { createDal } = require("../dal");

const buyer = "mock-customer-usr_customer_demo";
const merchantA = "mock-merchant-mer_hot_a";
const out = process.argv[2];
assert.ok(out);
const url = new URL(process.env.H404_PG_TEST_DATABASE_URL || "");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/h404_pgtest_c05");

async function main() {
  const pool = createPool({ test: true });
  const db = createDal(pool);
  const child = fork(path.join(__dirname, "../tests/a05_process.js"), ["public"], {
    env: { ...process.env, H404_WECHAT_LOGIN_MODE: "mock", H404_WECHAT_APP_SECRET: "", H404_MOCK_FIXTURES: "1", H404_DB_MODE: "postgres" },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const [port] = await once(child, "message", { signal: AbortSignal.timeout(20000) });
  const base = "http://127.0.0.1:" + port + "/api/v1";
  const result = { startedAt: new Date().toISOString() };
  async function raw(token, p, body, key) {
    const res = await fetch(base + p, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: { "content-type": "application/json", "idempotency-key": key || randomUUID(), ...(token ? { authorization: "Bearer " + token } : {}) },
    });
    const j = await res.json();
    return { status: res.status, code: j.code, data: j.data };
  }
  async function ok(token, p, body) {
    const r = await raw(token, p, body);
    assert.equal(r.status, 200, p + " " + JSON.stringify(r));
    return r.data;
  }
  const basket = (sku, quantity) => ({ channel: "hot_food", addressId: "addr_demo_001", items: [{ skuId: sku, quantity }] });
  try {
    const r1 = (await ok(null, "/auth/workbench", { role: "runner", actorId: "run_demo_001" })).token;
    const r2 = (await ok(null, "/auth/workbench", { role: "runner", actorId: "run_demo_002" })).token;

    // 1) duplicate callbacks: 20 orders, each hit by 8 concurrent succeed callbacks
    const dup = { orders: 20, callbacksPerOrder: 8, statuses: {}, succeededPayments: 0, duplicatedFlagTrue: 0, duplicatedFlagFalse: 0, ledgerRowsPerOrder: {} };
    for (let i = 0; i < dup.orders; i++) {
      const q = await ok(buyer, "/checkout/quote", basket("sku_hot_a_800", 2));
      const o = await ok(buyer, "/orders", { quoteId: q.quoteId, agreed: true });
      const p = await ok(buyer, "/orders/" + o.orderId + "/pay", { payChannel: "wechat_mock" });
      const rs = await Promise.all(Array.from({ length: dup.callbacksPerOrder }, () => raw(buyer, "/mock/payments/" + p.paymentId + "/succeed", {})));
      for (const r of rs) {
        const k = r.status + ":" + r.code;
        dup.statuses[k] = (dup.statuses[k] ?? 0) + 1;
        if (r.status === 200) r.data?.duplicated ? dup.duplicatedFlagTrue++ : dup.duplicatedFlagFalse++;
      }
      const rows = await db.one("SELECT count(*)::int n FROM settlement_entries WHERE business_ref_id=$1 OR business_ref_id IN (SELECT id FROM merchant_orders WHERE order_id=$1)", [o.orderId]);
      dup.ledgerRowsPerOrder[rows.n] = (dup.ledgerRowsPerOrder[rows.n] ?? 0) + 1;
      const sp = await db.one("SELECT count(*)::int n FROM payments WHERE order_id=$1 AND status='succeeded'", [o.orderId]);
      dup.succeededPayments += sp.n;
      const mo = await db.many("SELECT id FROM merchant_orders WHERE order_id=$1", [o.orderId]);
      dup.merchantOrdersPerOrder = dup.merchantOrdersPerOrder ?? {};
      dup.merchantOrdersPerOrder[mo.length] = (dup.merchantOrdersPerOrder[mo.length] ?? 0) + 1;
    }
    result.duplicateCallbacks = dup;

    // 2) concurrent claims: 20 ready tasks, each claimed concurrently by runner 1 and runner 2
    const claims = { tasks: 20, pairs: {}, winners: { run_demo_001: 0, run_demo_002: 0 }, tasksWithSingleOwner: 0 };
    for (let i = 0; i < claims.tasks; i++) {
      const q = await ok(buyer, "/checkout/quote", basket("sku_hot_a_800", 2));
      const o = await ok(buyer, "/orders", { quoteId: q.quoteId, agreed: true });
      const p = await ok(buyer, "/orders/" + o.orderId + "/pay", { payChannel: "wechat_mock" });
      await ok(buyer, "/mock/payments/" + p.paymentId + "/succeed", {});
      const mo = await db.one("SELECT id FROM merchant_orders WHERE order_id=$1", [o.orderId]);
      await ok(merchantA, "/merchant/orders/" + mo.id + "/ready", {});
      const task = await db.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [o.orderId]);
      const [a, b] = await Promise.all([raw(r1, "/deliveries/" + task.id + "/claim", {}), raw(r2, "/deliveries/" + task.id + "/claim", {})]);
      const key = [a.status, b.status].sort().join("/");
      claims.pairs[key] = (claims.pairs[key] ?? 0) + 1;
      const owner = await db.one("SELECT runner_id, status FROM delivery_tasks WHERE id=$1", [task.id]);
      if (owner.runner_id && owner.status === "assigned") claims.tasksWithSingleOwner++;
      if (owner.runner_id) claims.winners[owner.runner_id] = (claims.winners[owner.runner_id] ?? 0) + 1;
    }
    claims.assignedPerRunner = await db.many("SELECT runner_id, count(*)::int n FROM delivery_tasks WHERE runner_id IN ('run_demo_001','run_demo_002') AND status IN ('assigned','picked_up','delivering') GROUP BY runner_id ORDER BY runner_id");
    result.concurrentClaims = claims;

    // 3) inventory race on sku_hot_b_800: stock set to 10, 40 concurrent orders of quantity 2
    const sku = "sku_hot_b_800";
    const before = await db.one("SELECT stock_qty FROM skus WHERE id=$1", [sku]);
    await db.query("UPDATE skus SET stock_qty=10 WHERE id=$1", [sku]);
    const quotes = [];
    for (let i = 0; i < 40; i++) quotes.push(await ok(buyer, "/checkout/quote", basket(sku, 2)));
    const attempts = await Promise.all(quotes.map((q) => raw(buyer, "/orders", { quoteId: q.quoteId, agreed: true })));
    const inv = { sku, stockBefore: 10, attempts: 40, statuses: {} };
    for (const a of attempts) { const k = a.status + ":" + a.code; inv.statuses[k] = (inv.statuses[k] ?? 0) + 1; }
    const after = await db.one("SELECT stock_qty FROM skus WHERE id=$1", [sku]);
    inv.stockAfter = after.stock_qty;
    inv.createdOrders = attempts.filter((a) => a.status === 200).length;
    inv.reservedQtyForCreated = (await db.one("SELECT coalesce(sum(ir.quantity),0)::int q FROM inventory_reservations ir JOIN order_items oi ON oi.id=ir.order_item_id WHERE ir.sku_id=$1 AND ir.status IN ('reserved','confirmed') AND oi.order_id = ANY($2)", [sku, attempts.filter((a) => a.status === 200).map((a) => a.data.orderId)])).q;
    // cancel unpaid created orders to release stock, then confirm stock restored
    let cancelled = 0;
    for (const a of attempts.filter((x) => x.status === 200)) {
      const c = await raw(buyer, "/orders/" + a.data.orderId + "/cancel", { reason: "C05 inventory check" });
      if (c.status === 200) cancelled++; else inv.cancelStatuses = { ...(inv.cancelStatuses ?? {}), [c.status + ":" + c.code]: 1 };
    }
    inv.cancelled = cancelled;
    inv.stockAfterCancel = (await db.one("SELECT stock_qty FROM skus WHERE id=$1", [sku])).stock_qty;
    await db.query("UPDATE skus SET stock_qty=$2 WHERE id=$1", [sku, before.stock_qty]);
    result.inventoryRace = inv;

    // 4) global reconciliation
    const g = {};
    g.orders = await db.one("SELECT count(*)::int total, count(*) FILTER (WHERE payment_status='paid')::int paid, count(*) FILTER (WHERE fulfillment_status='delivered')::int delivered, count(*) FILTER (WHERE payment_status='unpaid')::int unpaid FROM orders");
    g.paymentAmountMismatch = (await db.one("SELECT count(*)::int n FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.status='succeeded' AND p.amount_fen<>o.total_fen")).n;
    g.duplicateSucceededPayments = (await db.one("SELECT count(*)::int n FROM (SELECT order_id FROM payments WHERE status='succeeded' AND order_id IS NOT NULL GROUP BY order_id HAVING count(*)>1) x")).n;
    g.negativeStock = (await db.one("SELECT count(*)::int n FROM skus WHERE stock_qty<0")).n;
    g.duplicateRunnerPayable = (await db.one("SELECT count(*)::int n FROM (SELECT business_ref_id FROM settlement_entries WHERE entry_type='runner_payable' GROUP BY business_ref_id HAVING count(*)>1) x")).n;
    g.runnerPayable = await db.one("SELECT count(*)::int n, coalesce(sum(amount_fen),0)::int fen FROM settlement_entries WHERE entry_type='runner_payable'");
    g.deliveredTasks = (await db.one("SELECT count(*)::int n FROM delivery_tasks WHERE status='delivered'")).n;
    g.tasksByStatus = await db.many("SELECT status, count(*)::int n FROM delivery_tasks GROUP BY status ORDER BY status");
    g.duplicateSettlementKeys = (await db.one("SELECT count(*)::int n FROM (SELECT settlement_key FROM settlement_entries GROUP BY settlement_key HAVING count(*)>1) x")).n;
    g.reservations = await db.many("SELECT status, count(*)::int n, coalesce(sum(quantity),0)::int qty FROM inventory_reservations GROUP BY status ORDER BY status");
    g.stockA = await db.one("SELECT stock_qty FROM skus WHERE id='sku_hot_a_800'");
    // stock consumed = 2 per sku_hot_a_800 order that reserved and did not release
    g.stockAConsumedExpected = (await db.one("SELECT coalesce(sum(quantity),0)::int q FROM inventory_reservations WHERE sku_id='sku_hot_a_800' AND status IN ('reserved','confirmed')")).q;
    result.reconciliation = g;
  } finally {
    if (child.exitCode === null) { const ex = once(child, "exit"); child.kill("SIGKILL"); await ex; }
    await pool.end();
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
