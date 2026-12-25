"use strict";
process.env.H404_MOCK_FIXTURES = "1";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { validate } = require("../../mock/lib/schema");
const { isolated } = require("./isolated");

// Node runs this test file in its own process. Share one ephemeral key with its restarted children.
process.env.H404_MOCK_SIGNING_KEY = randomUUID();
const { createOrderPersistence, receiptFor } = require("../pg_orders");

async function ledger(db) {
  return db.one(`SELECT
    sum(CASE WHEN action IN ('grant','release','restore') THEN quantity
      WHEN action IN ('reserve','expire') THEN -quantity ELSE 0 END)::int available,
    sum(CASE WHEN action='reserve' THEN quantity WHEN action IN ('consume','release') THEN -quantity ELSE 0 END)::int reserved,
    sum(CASE WHEN action='consume' THEN quantity WHEN action='restore' THEN -quantity ELSE 0 END)::int consumed
    FROM entitlement_ledger`);
}

const shop = "convenience";
const hot = "hot_food";
const purchases = "/membership/purchases";

async function setup(t) {
  const { db, schema, pool } = await isolated(t);
  let child, port;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  async function restart() {
    await stop();
    child = fork(require.resolve("./a03_process"), [schema], {
      env: { ...process.env, H404_DB_MODE: "postgres" }
    });
    [port] = await once(child, "message", { signal: AbortSignal.timeout(10000) });
  }
  t.after(stop);
  await restart();
  async function api(path, body, expected = "OK", admin = false) {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { authorization: "Bearer mock-" + (admin ? "admin-adm_demo" : "customer-usr_customer_demo"),
        "content-type": "application/json", "idempotency-key": randomUUID() }
    });
    const json = await res.json();
    if (!expected) return json;
    assert.equal(json.code, expected, JSON.stringify(json));
    return json.data;
  }
  const quote = (noodleQty = 1, buyPass = false, quantity = 2) => api("/checkout/quote", {
    channel: shop, addressId: "addr_demo_001", items: [{ skuId: "shop-noodles::普通桶", quantity }],
    noodleQty, buyPass, totalFen: 1, deliveryFeeFen: 99, remainingFreeNoodleUses: 999
  });
  const order = (q, code) => api("/orders", { quoteId: q.quoteId, agreed: true, totalFen: 1 }, code);
  const prepare = path => api(path + "/pay", { payChannel: "wechat_mock", amountFen: 1 });
  const callback = (p, outcome = "succeed", code) => api("/mock/payments/" + p.paymentId + "/" + outcome, {}, code);
  async function buy(channel) {
    const p = await api(purchases, { channel, agreed: true });
    const pay = await prepare(purchases + "/" + p.purchaseId);
    assert.equal(pay.amountFen, 399);
    return callback(pay);
  }
  const remaining = async () => (await api("/membership/me")).items.find(x => x.channel === shop).remainingFreeNoodleUses;
  return { db, pool, restart, api, quote, order, prepare, callback, buy, remaining };
}

test("A03 独立周期、免起送、重复购买及开通、退款、到期报价失效", async t => {
  const { db, api, quote, order, buy, remaining } = await setup(t);
  const h = await buy(hot);
  assert.equal(Date.parse(h.membership.expiresAt) - Date.parse(h.membership.startAt), 2592000000);
  assert.equal((await api("/checkout/quote", { channel: hot, addressId: "addr_demo_001",
    items: [{ skuId: "sku_hot_a_800", quantity: 1 }] })).totalFen, 800);
  const normal = await quote();
  assert.equal(normal.totalFen, 950);
  const s = await buy(shop);
  await order(normal, "QUOTE_CHANGED");
  assert.equal(await remaining(), 5);
  for (const channel of [hot, shop]) await api(purchases, { channel, agreed: true }, "MEMBER_ALREADY_ACTIVE");
  const discounted = await quote();
  const refund = await api(purchases + "/" + s.membershipPurchaseId + "/refund", {});
  assert.equal(refund.status, "succeeded");
  await order(discounted, "QUOTE_CHANGED");
  assert.equal((await quote()).totalFen, 950);
  await buy(shop);
  const stale = await quote();
  await db.query(`UPDATE memberships SET start_at=now()-interval '31 days',expires_at=now()-interval '1 day'
    WHERE channel='convenience' AND status='active'`);
  await order(stale, "QUOTE_CHANGED");
  await buy(shop);
  assert.equal(await remaining(), 5);
  assert.equal((await db.one("SELECT count(*)::int n FROM memberships WHERE status='active'")).n, 2);
});

test("A03 合购、回滚、重复回调、重启后读回权益、订单、支付、退款与事件", async t => {
  const { db, api, restart, quote, order, prepare, callback, remaining, buy } = await setup(t);
  assert.equal((await quote()).totalFen, 950);
  const combined = await quote(1, true);
  assert.equal(combined.totalFen, 1199);
  const unchecked = await quote(1, false);
  assert.equal(unchecked.totalFen, 950);
  const normal = await order(unchecked);
  const regular = await prepare("/orders/" + normal.orderId);
  assert.equal(regular.amountFen, 950);
  await callback(regular);
  const o = await order(combined);
  const path = "/orders/" + o.orderId;
  const payments = await Promise.all(Array.from({ length: 6 }, () => prepare(path)));
  const pay = payments[0];
  assert.ok(payments.every(p => p.paymentId === pay.paymentId && p.amountFen === 1199));
  await db.query(`ALTER TABLE outbox_events ADD CONSTRAINT inject_failure
    CHECK(event_type <> 'membership.activated')`);
  await callback(pay, "succeed", "INTERNAL");
  assert.equal((await db.one("SELECT count(*)::int n FROM memberships")).n, 0);
  assert.equal((await api(path)).paymentStatus, "unpaid");
  assert.equal((await callback(pay, "pending")).status, "pending");
  await db.query("ALTER TABLE outbox_events DROP CONSTRAINT inject_failure");
  const results = await Promise.all(Array.from({ length: 10 }, () => callback(pay)));
  assert.equal(results.filter(x => !x.duplicated).length, 1);
  assert.equal((await callback(pay)).duplicated, true);
  assert.equal((await db.one("SELECT count(*)::int n FROM memberships")).n, 1);
  assert.equal(await remaining(), 4);
  assert.deepEqual(await ledger(db), { available: 4, reserved: 1, consumed: 0 });
  const h = await buy(hot);
  await api(purchases + "/" + h.membershipPurchaseId + "/refund", {});
  await restart();
  assert.equal(await remaining(), 4);
  assert.equal((await api(path)).totalFen, 1199);
  assert.equal((await api(path)).paymentStatus, "paid");
  assert.equal((await callback(pay)).duplicated, true);
  const refund = await api(purchases + "/" + o.membershipPurchaseId + "/refund", {});
  assert.equal(refund.status, "pending_review");
  await restart();
  const rows = (await api(purchases)).items;
  assert.equal(rows.find(x => x.channel === hot).membershipStatus, "refunded");
  assert.equal(rows.find(x => x.channel === shop).refundStatus, "pending_review");
  assert.equal(await remaining(), 0);
  const events = (await api("/events/outbox?pageSize=50", undefined, "OK", true)).items;
  for (const e of events) {
    if (["membership.activated", "payment.succeeded", "entitlement.updated"].includes(e.eventType)) {
      const schema = require("../../../docs/contracts/schemas/" + e.eventType + ".schema.json");
      assert.deepEqual(validate(schema, e.data), []);
    }
  }
  assert.equal(events.filter(e => e.eventType === "membership.activated" && e.data.paymentId === pay.paymentId).length, 1);
  assert.ok(events.some(e => e.eventType === "refund.updated" && e.data.status === "pending_review"));
  assert.equal((await db.one("SELECT status FROM refunds WHERE id=$1", [refund.refundId])).status, "pending");
});

test("A03 末次并发预留、失败与取消释放、消费失效、审核后恢复", async t => {
  const { db, api, quote, order, prepare, callback, remaining, buy } = await setup(t);
  await buy(shop);
  const stale = await quote();
  const first = await order(await quote(4, false, 4));
  await callback(await prepare("/orders/" + first.orderId));
  await order(stale, "QUOTE_CHANGED");
  assert.equal(await remaining(), 1);
  for (const outcome of ["fail", "cancel"]) {
    const o = await order(await quote());
    assert.equal(await remaining(), 0);
    await callback(await prepare("/orders/" + o.orderId), outcome);
    assert.equal(await remaining(), 1);
  }
  const quotes = await Promise.all(Array.from({ length: 16 }, () => quote()));
  const results = await Promise.all(quotes.map(q => order(q, null)));
  assert.equal(results.filter(r => r.code === "QUOTE_CHANGED").length, 15);
  const path = "/orders/" + results.find(r => r.code === "OK").data.orderId;
  await callback(await prepare(path));
  assert.equal(await remaining(), 0);
  assert.equal((await quote()).noodleServiceFeeFen, 100);
  assert.deepEqual(await ledger(db), { available: 0, reserved: 5, consumed: 0 });
  const r = await api(path + "/cancel", {});
  assert.equal(r.status, "pending_review");
  await api("/admin/refunds/" + r.refundId + "/approve", { reason: "未制作" }, "OK", true);
  assert.equal(await remaining(), 1);
});

test("A03 合购取消、迟到回调、未使用退款释放预留、免配送也需审核", async t => {
  const { db, api, quote, order, prepare, callback, buy, remaining } = await setup(t);
  const combined = await order(await quote(1, true));
  const pay = await prepare("/orders/" + combined.orderId);
  await callback(pay, "cancel");
  assert.equal((await callback(pay)).status, "refund_pending");
  assert.equal((await db.one("SELECT count(*)::int n FROM memberships")).n, 0);
  const pass = await buy(shop);
  const pending = await order(await quote());
  assert.equal(await remaining(), 4);
  const refundPath = purchases + "/" + pass.membershipPurchaseId + "/refund";
  const refunds = await Promise.all([api(refundPath, {}), api(refundPath, {})]);
  assert.equal(refunds[0].refundId, refunds[1].refundId);
  assert.equal(refunds[0].status, "pending_review");
  assert.equal((await api("/orders/" + pending.orderId)).paymentStatus, "closed");
  assert.equal((await db.one("SELECT quantity FROM entitlement_ledger WHERE action='release'")).quantity, 1);
  const h = await buy(hot);
  const q = await api("/checkout/quote", { channel: hot, addressId: "addr_demo_001",
    items: [{ skuId: "sku_hot_test_1500", quantity: 1 }] });
  const o = await order(q);
  await callback(await prepare("/orders/" + o.orderId));
  const r = await api(purchases + "/" + h.membershipPurchaseId + "/refund", {});
  assert.equal(r.status, "pending_review");
  await api("/admin/refunds/" + r.refundId + "/approve", { reason: "模拟审核" }, "OK", true);
  assert.equal((await db.one("SELECT status FROM refunds WHERE id=$1", [r.refundId])).status, "succeeded");
});

test("A03 paid reservation survives expiry and is consumed exactly once on completion", async t => {
  const { db, buy, quote, order, prepare, callback, remaining } = await setup(t);
  const service = createOrderPersistence({ db });
  await buy(shop);
  const reserved = { available: 4, reserved: 1, consumed: 0 };
  const o = await order(await quote());
  assert.deepEqual(await ledger(db), reserved);
  await callback(await prepare("/orders/" + o.orderId));
  assert.deepEqual(await ledger(db), reserved);
  const cancelled = await order(await quote());
  await callback(await prepare("/orders/" + cancelled.orderId));
  assert.equal(await service.releaseNoodleEntitlement(cancelled.orderId, randomUUID()), true);
  assert.equal(await service.releaseNoodleEntitlement(cancelled.orderId, randomUUID()), false);
  assert.deepEqual(await ledger(db), reserved);
  await db.query("UPDATE memberships SET start_at=now()-interval '31 days',expires_at=now()-interval '1 day'");
  assert.equal(await remaining(), 0);
  assert.deepEqual(await ledger(db), { ...reserved, available: 0 });
  assert.equal(await service.consumeNoodleEntitlement(o.orderId, randomUUID()), true);
  assert.equal(await service.consumeNoodleEntitlement(o.orderId, randomUUID()), false);
  assert.equal(await service.releaseNoodleEntitlement(o.orderId, randomUUID()), false);
  assert.deepEqual(await ledger(db), { available: 0, reserved: 0, consumed: 1 });
});

test("A03 outbox cursor follows reverse commit order on two connections", async t => {
  const { pool, api } = await setup(t);
  const a = await pool.connect();
  const b = await pool.connect();
  const insert = `INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,
    aggregate_id,aggregate_version,payload,dedupe_key,status)
    VALUES ($1,'order.created',1,'order',$1,1,'{}',$1,'pending')`;
  const poll = async after => (await api("/events/outbox?pageSize=1&afterEventId=" + after,
    undefined, "OK", true)).items.map(e => e.eventId);
  try {
    await a.query("BEGIN");
    await a.query(insert, ["A"]);
    await b.query("BEGIN");
    await b.query(insert, ["B"]);
    await b.query("COMMIT");
    assert.deepEqual(await poll(""), ["B"]);
    await a.query("COMMIT");
    assert.deepEqual(await poll("B"), ["A"]);
    assert.deepEqual(await poll("A"), []);
  } finally {
    a.release(true);
    b.release(true);
  }
});

test("A03 T34 simultaneous first purchases and identical signed webhook after restart", async t => {
  const { db, api, prepare, restart } = await setup(t);
  const submit = () => api(purchases, { channel: shop, agreed: true }, null);
  const results = await Promise.all([submit(), submit()]);
  assert.deepEqual(results.map(r => r.code).sort(), ["OK", "PAYMENT_PENDING"]);
  const pay = await prepare(purchases + "/" + results.find(r => r.code === "OK").data.purchaseId);
  const receipt = receiptFor(await db.one("SELECT * FROM payments WHERE id=$1", [pay.paymentId]), "succeeded");
  const replay = () => api("/webhooks/wechatpay", receipt);
  assert.equal((await replay()).duplicated, false);
  await restart();
  assert.equal((await replay()).duplicated, true);
  assert.deepEqual(await ledger(db), { available: 5, reserved: 0, consumed: 0 });
  assert.equal((await db.one("SELECT count(*)::int n FROM membership_purchases")).n, 1);
});

test("A03 membership refund races payment on a reserved order", async t => {
  const { db, api, buy, quote, order, prepare, callback } = await setup(t);
  const pass = await buy(shop);
  const o = await order(await quote());
  const pay = await prepare("/orders/" + o.orderId);
  const [refund, payment] = await Promise.all([
    api(purchases + "/" + pass.membershipPurchaseId + "/refund", {}), callback(pay)
  ]);
  assert.equal(refund.status, "pending_review");
  const row = await db.one("SELECT payment_status FROM orders WHERE id=$1", [o.orderId]);
  assert.ok(["paid", "closed"].includes(row.payment_status));
  const paid = row.payment_status === "paid";
  assert.equal(payment.status, paid ? "succeeded" : "refund_pending");
  assert.equal((await ledger(db)).reserved, paid ? 1 : 0);
  assert.equal((await db.one("SELECT status FROM memberships")).status, "refund_pending");
});

test("A03 disabled plans, coupons, changed discounts and off-sale products invalidate checkout", async t => {
  const { db, api, quote, order } = await setup(t);
  const combined = await quote(1, true);
  await db.query("UPDATE membership_plans SET enabled=false WHERE channel='convenience'");
  for (const path of ["/membership/plans", "/memberships/plans"])
    assert.deepEqual((await api(path)).plans.map(p => p.channel), [hot]);
  await order(combined, "QUOTE_CHANGED");
  const q = await api("/checkout/quote", { channel: shop, addressId: "addr_demo_001", couponId: "c2",
    items: [{ skuId: "shop-noodles::普通桶", quantity: 2 }] });
  await db.query("UPDATE coupons SET status='disabled' WHERE id='c2'");
  await order(q, "QUOTE_CHANGED");
  await db.query("UPDATE coupons SET status='active',discount_fen=100 WHERE id='c2'");
  await order(q, "QUOTE_CHANGED");
  const regular = await quote();
  await db.query("UPDATE products SET status='off_sale'");
  await order(regular, "OUT_OF_STOCK");
  assert.equal((await db.one("SELECT count(*)::int n FROM orders")).n, 0);
});

test("A03 unused expired pass requires manual review", async t => {
  const { db, api, buy } = await setup(t);
  const pass = await buy(shop);
  await db.query("UPDATE memberships SET start_at=now()-interval '31 days',expires_at=now()-interval '1 day'");
  assert.equal((await api(purchases + "/" + pass.membershipPurchaseId + "/refund", {})).status, "pending_review");
  assert.equal((await db.one("SELECT status FROM memberships")).status, "expired");
});

test("A03 PG rejects non-loopback binding before opening the pool", () => {
  const result = require("node:child_process").spawnSync(process.execPath, [require.resolve("../../mock/server")], {
    env: { ...process.env, H404_DB_MODE: "postgres", H404_MOCK_HOST: "0.0.0.0" },
    encoding: "utf8", timeout: 5000
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /loopback H404_MOCK_HOST/);
});

test("A03 deferred workbench routes explicitly return 404", async t => {
  const { api } = await setup(t);
  for (const path of ["/merchant/settings", "/deliveries/available"])
    await api(path, undefined, "NOT_FOUND");
});

test("A03 purchase and activation use the enabled PostgreSQL plan", async t => {
  const { db, api, prepare, callback, remaining } = await setup(t);
  await db.query("UPDATE membership_plans SET noodle_free_uses_per_period=7 WHERE channel=$1", [shop]);
  const input = { channel: shop, agreed: true };
  const p = await api(purchases, input);
  assert.equal(p.freeUses, 7);
  const pay = await prepare(purchases + "/" + p.purchaseId);
  await db.query("UPDATE membership_plans SET enabled=false WHERE channel=$1", [shop]);
  await callback(pay, "succeed", "ORDER_STATE_CONFLICT");
  assert.equal((await db.one("SELECT count(*)::int n FROM memberships")).n, 0);
  await db.query("UPDATE membership_plans SET enabled=true WHERE channel=$1", [shop]);
  await callback(pay);
  assert.equal(await remaining(), 7);
  assert.equal((await api(purchases)).items[0].freeUses, 7);
});

test("A03 refund approval revokes a paid reservation released after expiry", async t => {
  const { db, api, buy, quote, order, prepare, callback, remaining } = await setup(t);
  const pass = await buy(shop);
  const o = await order(await quote());
  await callback(await prepare("/orders/" + o.orderId));
  await db.query("UPDATE memberships SET start_at=now()-interval '31 days',expires_at=now()-interval '1 day'");
  await remaining();
  assert.equal((await ledger(db)).available, 0);
  await createOrderPersistence({ db }).releaseNoodleEntitlement(o.orderId, randomUUID());
  assert.equal((await ledger(db)).available, 1);
  const r = await api(purchases + "/" + pass.membershipPurchaseId + "/refund", {});
  await api("/admin/refunds/" + r.refundId + "/approve", { reason: "模拟审核" }, "OK", true);
  assert.equal((await db.one("SELECT status FROM memberships")).status, "refunded");
  assert.deepEqual(await ledger(db), { available: 0, reserved: 0, consumed: 0 });
});
