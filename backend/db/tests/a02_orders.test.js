"use strict";
process.env.H404_MOCK_FIXTURES = "1";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const { createTestSchema } = require("../checks/isolated_schema");
const { migrate } = require("../migrate");
const { createOrderPersistence, receiptFor } = require("../pg_orders");
const { signature } = require("../../mock/lib/commerce");
const { start } = require("../../mock/server");
const { validate } = require("../../mock/lib/schema");
const envelopeSchema = require("../../../docs/contracts/schemas/event-envelope.schema.json");

const CUSTOMER = "mock-customer-usr_customer_demo";
const MERCHANT_A = "mock-merchant-mer_hot_a";
const MERCHANT_B = "mock-merchant-mer_hot_b";
const ADMIN = "mock-admin-adm_demo";
const RUNNER = "mock-runner-run_demo_001";

function auth(token) {
  return { Authorization: "Bearer " + token };
}

function idem(token, key) {
  return { ...auth(token), "Idempotency-Key": key };
}

function request(port, method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers: Object.assign({
        "Content-Type": "application/json",
        "X-Request-Id": "req_a02_" + Math.random().toString(16).slice(2)
      }, headers || {}, payload ? { "Content-Length": Buffer.byteLength(payload) } : {})
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
        resolve({ status: res.statusCode, body: json, headers: res.headers });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function boot(t) {
  const env = await createTestSchema();
  let server = null;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await env.close();
  });
  await migrate(env.pool);
  const persistence = createOrderPersistence({ db: env.db });
  server = await start(0, { persistence });
  return { ...env, persistence, server, port: server.address().port };
}

async function quote(port, channel, items, extra = {}) {
  const response = await request(port, "POST", "/api/v1/checkout/quote", {
    channel,
    items,
    addressId: "addr_demo_001",
    couponId: null,
    noodleQty: 0,
    ...extra
  }, auth(CUSTOMER));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.code, "OK", JSON.stringify(response.body));
  return response.body.data;
}

async function create(port, quoteId, body = {}, key = "ord-" + quoteId) {
  return request(port, "POST", "/api/v1/orders", { quoteId, ...body }, idem(CUSTOMER, key));
}

async function prepare(port, orderId, payChannel = "wechat_mock", extra = {}) {
  return request(port, "POST", "/api/v1/orders/" + orderId + "/pay", {
    payChannel,
    ...extra
  }, idem(CUSTOMER, "pay-" + orderId));
}

async function succeed(port, paymentId) {
  return request(port, "POST", "/api/v1/mock/payments/" + paymentId + "/succeed", {}, auth(CUSTOMER));
}

async function activateConvenienceMembership(port, key = "activate-convenience") {
  const response = await request(port, "POST", "/api/v1/mock/membership/activate", {
    channel: "convenience"
  }, idem(CUSTOMER, key));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}

async function membershipMe(port) {
  const response = await request(port, "GET", "/api/v1/membership/me", undefined, auth(CUSTOMER));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}

async function eventCounts(db) {
  const rows = await db.many(
    "SELECT event_type, count(*)::int AS count FROM outbox_events GROUP BY event_type ORDER BY event_type"
  );
  return Object.fromEntries(rows.map(row => [row.event_type, row.count]));
}

function runA02Child(action, schema, ...args) {
  return execFile(process.execPath, [
    path.join(__dirname, "a02_process.js"), action, schema, ...args
  ], { timeout: 30000 }).then(result => JSON.parse(result.stdout));
}

test("A02 热食跨店下单拆子单、只收一次配送费，服务端忽略客户端金额", async t => {
  const { db, port } = await boot(t);
  const q = await quote(port, "hot_food", [
    { skuId: "sku_hot_a_800", quantity: 1 },
    { skuId: "sku_hot_b_800", quantity: 1 }
  ]);
  assert.equal(q.subtotalFen, 1600);
  assert.equal(q.deliveryFeeFen, 100);
  assert.equal(q.totalFen, 1700);
  assert.equal(q.merchantCount, 2);

  const stockBefore = await db.many(
    "SELECT id, stock_qty FROM skus WHERE id IN ('sku_hot_a_800', 'sku_hot_b_800') ORDER BY id"
  );
  const created = await create(port, q.quoteId, {
    totalFen: 1,
    goodsTotalFen: 1,
    amountFen: 1,
    remark: "当面交"
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.data.totalFen, 1700);
  assert.equal(created.body.data.goodsTotalFen, 1700);
  const orderId = created.body.data.orderId;

  const orderRow = await db.one("SELECT total_fen, payment_status FROM orders WHERE id = $1", [orderId]);
  assert.deepEqual(orderRow, { total_fen: 1700, payment_status: "unpaid" });
  assert.equal((await db.one("SELECT count(*)::int AS n FROM order_items WHERE order_id = $1", [orderId])).n, 2);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM inventory_reservations ir JOIN order_items oi ON oi.id = ir.order_item_id WHERE oi.order_id = $1 AND ir.status = 'reserved'", [orderId])).n, 2);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM merchant_orders WHERE order_id = $1", [orderId])).n, 0);
  const stockAfterCreate = await db.many(
    "SELECT id, stock_qty FROM skus WHERE id IN ('sku_hot_a_800', 'sku_hot_b_800') ORDER BY id"
  );
  assert.deepEqual(stockAfterCreate, stockBefore.map(row => ({ ...row, stock_qty: row.stock_qty - 1 })));

  const pay = await prepare(port, orderId, "wechat_mock", { amountFen: 1, totalFen: 1 });
  assert.equal(pay.status, 200, JSON.stringify(pay.body));
  assert.equal(pay.body.data.amountFen, 1700);
  const paymentRow = await db.one("SELECT amount_fen, status FROM payments WHERE id = $1", [pay.body.data.paymentId]);
  assert.deepEqual(paymentRow, { amount_fen: 1700, status: "pending" });

  const paid = await succeed(port, pay.body.data.paymentId);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.data.status, "succeeded");
  assert.equal(paid.body.data.duplicated, false);

  const merchantRows = await db.many(
    "SELECT merchant_id, kitchen_status FROM merchant_orders WHERE order_id = $1 ORDER BY merchant_id",
    [orderId]
  );
  assert.deepEqual(merchantRows, [
    { merchant_id: "mer_hot_a", kitchen_status: "accepted" },
    { merchant_id: "mer_hot_b", kitchen_status: "accepted" }
  ]);
  assert.equal((await db.one("SELECT payment_status, fulfillment_status FROM orders WHERE id = $1", [orderId])).payment_status, "paid");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM inventory_reservations ir JOIN order_items oi ON oi.id = ir.order_item_id WHERE oi.order_id = $1 AND ir.status = 'confirmed'", [orderId])).n, 2);
  assert.deepEqual(await db.many(
    "SELECT id, stock_qty FROM skus WHERE id IN ('sku_hot_a_800', 'sku_hot_b_800') ORDER BY id"
  ), stockAfterCreate);
  assert.deepEqual(await eventCounts(db), {
    "delivery.task_opened": 1,
    "merchant.accepted": 2,
    "merchant.order_created": 2,
    "payment.succeeded": 1,
    "print.requested": 2
  });

  const customerOrder = await request(port, "GET", "/api/v1/orders/" + orderId, undefined, auth(CUSTOMER));
  assert.equal(customerOrder.status, 200, JSON.stringify(customerOrder.body));
  assert.equal(customerOrder.body.data.paymentStatus, "paid");
  assert.equal(customerOrder.body.data.totalFen, 1700);
  assert.equal(customerOrder.body.data.merchantOrders.length, 2);
  assert.ok(customerOrder.body.data.merchantOrders.every(row => row.pickupCode === undefined));

  const mineA = await request(port, "GET", "/api/v1/merchant/orders", undefined, auth(MERCHANT_A));
  const mineB = await request(port, "GET", "/api/v1/merchant/orders", undefined, auth(MERCHANT_B));
  assert.equal(mineA.body.data.items.length, 1);
  assert.equal(mineB.body.data.items.length, 1);
  assert.ok(mineA.body.data.items[0].pickupCode);

  const outbox = await request(port, "GET", "/api/v1/events/outbox?pageSize=50", undefined, auth(ADMIN));
  assert.equal(outbox.status, 200);
  assert.equal(outbox.body.data.items.length, 8);
  for (const event of outbox.body.data.items) {
    assert.deepEqual(validate(envelopeSchema, event), [], JSON.stringify(event));
    assert.ok(!JSON.stringify(event.data).includes("deliveryCode"));
  }
  assert.equal((await db.one("SELECT count(*)::int AS n FROM outbox_events WHERE status = 'pending'")).n, 8);
  t.diagnostic("tamper body totalFen=1 amountFen=1 -> order/payment amount=1700");
  t.diagnostic("hot_food cross merchants=2 deliveryFee=100 total=1700 outbox=8 payment=succeeded");
});

test("A02 小卖部普通订单可创建、模拟付款并在重启前查询", async t => {
  const { db, port } = await boot(t);
  const q = await quote(port, "convenience", [{ skuId: "sku_conv_test_750", quantity: 1 }]);
  assert.equal(q.totalFen, 800);
  const created = await create(port, q.quoteId, { totalFen: 1 });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const orderId = created.body.data.orderId;
  const pay = await prepare(port, orderId, "alipay_mock", { amountFen: 1 });
  assert.equal(pay.body.data.amountFen, 800);
  const paid = await succeed(port, pay.body.data.paymentId);
  assert.equal(paid.body.data.status, "succeeded");

  assert.deepEqual(await db.many(
    "SELECT payment_status, fulfillment_status, total_fen FROM orders WHERE id = $1",
    [orderId]
  ), [{ payment_status: "paid", fulfillment_status: "preparing", total_fen: 800 }]);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM merchant_orders WHERE order_id = $1", [orderId])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payments WHERE order_id = $1 AND status = 'succeeded'", [orderId])).n, 1);
  assert.deepEqual(await eventCounts(db), {
    "delivery.task_opened": 1,
    "merchant.accepted": 1,
    "merchant.order_created": 1,
    "payment.succeeded": 1,
    "print.requested": 1
  });

  const list = await request(port, "GET", "/api/v1/orders", undefined, auth(CUSTOMER));
  assert.equal(list.status, 200);
  assert.equal(list.body.data.items.length, 1);
  assert.equal(list.body.data.items[0].orderId, orderId);
  assert.equal(list.body.data.items[0].channel, "convenience");
  assert.equal(list.body.data.items[0].totalFen, 800);
  t.diagnostic("convenience order=paid total=800 merchantOrders=1 outbox=4");
});

test("A02 并发重复支付回调只结算一次，不重复扣库存、子单和事件", async t => {
  const { db, port } = await boot(t);
  const q = await quote(port, "convenience", [{ skuId: "sku_conv_test_750", quantity: 1 }]);
  const created = await create(port, q.quoteId);
  const orderId = created.body.data.orderId;
  const pay = await prepare(port, orderId);
  const paymentId = pay.body.data.paymentId;
  const stockAfterCreate = await db.one("SELECT stock_qty FROM skus WHERE id = 'sku_conv_test_750'");

  const results = await Promise.all(Array.from({ length: 5 }, () => succeed(port, paymentId)));
  assert.ok(results.every(row => row.status === 200), JSON.stringify(results.map(row => row.body)));
  assert.equal(results.filter(row => row.body.data.duplicated === false).length, 1);
  assert.equal(results.filter(row => row.body.data.duplicated === true).length, 4);

  const repeat = await succeed(port, paymentId);
  assert.equal(repeat.body.data.duplicated, true);
  assert.deepEqual(await db.many(
    "SELECT id, stock_qty FROM skus WHERE id = 'sku_conv_test_750'"
  ), [{ id: "sku_conv_test_750", stock_qty: stockAfterCreate.stock_qty }]);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM orders WHERE id = $1", [orderId])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payments WHERE order_id = $1", [orderId])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM merchant_orders WHERE order_id = $1", [orderId])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM inventory_reservations ir JOIN order_items oi ON oi.id = ir.order_item_id WHERE oi.order_id = $1", [orderId])).n, 1);
  assert.deepEqual(await eventCounts(db), {
    "delivery.task_opened": 1,
    "merchant.accepted": 1,
    "merchant.order_created": 1,
    "payment.succeeded": 1,
    "print.requested": 1
  });
  t.diagnostic("concurrent callbacks=5 settled=1 duplicated=4 stock=999 merchantOrders=1 events=4");
});

test("A02 幂等键并发创建只落一单，同报价不同键只允许一次", async t => {
  const { db, port } = await boot(t);
  const q = await quote(port, "hot_food", [{ skuId: "sku_hot_test_1500", quantity: 1 }]);
  const [a, b] = await Promise.all([
    create(port, q.quoteId, {}, "same-create-key"),
    create(port, q.quoteId, {}, "same-create-key")
  ]);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(a.body.data.orderId, b.body.data.orderId);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM orders WHERE quote_id = $1", [q.quoteId])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.quote_id = $1", [q.quoteId])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM inventory_reservations ir JOIN order_items oi ON oi.id = ir.order_item_id JOIN orders o ON o.id = oi.order_id WHERE o.quote_id = $1", [q.quoteId])).n, 1);
  assert.equal((await db.one("SELECT stock_qty FROM skus WHERE id = 'sku_hot_test_1500'")).stock_qty, 999);

  const q2 = await quote(port, "hot_food", [{ skuId: "sku_hot_test_1500", quantity: 1 }]);
  const [c, d] = await Promise.all([
    create(port, q2.quoteId, {}, "different-key-a"),
    create(port, q2.quoteId, {}, "different-key-b")
  ]);
  assert.deepEqual([c.status, d.status].sort(), [200, 409]);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM orders WHERE quote_id = $1", [q2.quoteId])).n, 1);
  const conflict = c.status === 409 ? c : d;
  assert.equal(conflict.body.code, "ORDER_STATE_CONFLICT");
  t.diagnostic("same key concurrent orders=1; same quote different keys statuses=200,409");
});

test("A02-01 PostgreSQL 双月卡回调仅使用数据库", async t => {
  const { port, server, db } = await boot(t);
  const purchased = await request(port, "POST", "/api/v1/membership/purchases", {
    channel: "convenience",
    agreed: true
  }, idem(CUSTOMER, "member-purchase-webhook"));
  assert.equal(purchased.status, 200, JSON.stringify(purchased.body));
  const purchaseId = purchased.body.data.purchaseId;

  const prepared = await request(port, "POST", "/api/v1/membership/purchases/" + purchaseId + "/pay", {
    payChannel: "wechat_mock"
  }, idem(CUSTOMER, "member-pay-webhook"));
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  const payment = await db.one("SELECT * FROM payments WHERE id=$1", [prepared.body.data.paymentId]);
  assert.equal(server.h404State.payments.size, 0);
  const callback = await request(port, "POST", "/api/v1/webhooks/wechatpay", receiptFor(payment, "succeeded"));
  assert.equal(callback.status, 200, JSON.stringify(callback.body));
  assert.equal(callback.body.data.status, "succeeded");
  assert.equal(callback.body.data.duplicated, false);
  assert.equal(callback.body.data.membershipPurchaseId, purchaseId);

  const membership = await membershipMe(port);
  const convenience = membership.items.find(row => row.channel === "convenience");
  assert.equal(convenience.active, true);
  assert.equal(convenience.remainingFreeNoodleUses, 5);

  const hotPurchase = await request(port, "POST", "/api/v1/membership/purchases", {
    channel: "hot_food",
    agreed: true
  }, idem(CUSTOMER, "member-purchase-alipay-webhook"));
  assert.equal(hotPurchase.status, 200, JSON.stringify(hotPurchase.body));
  const hotPrepared = await request(port, "POST", "/api/v1/membership/purchases/" +
    hotPurchase.body.data.purchaseId + "/pay", {
    payChannel: "alipay_mock"
  }, idem(CUSTOMER, "member-pay-alipay-webhook"));
  assert.equal(hotPrepared.status, 200, JSON.stringify(hotPrepared.body));
  const hotPayment = await db.one("SELECT * FROM payments WHERE id=$1", [hotPrepared.body.data.paymentId]);
  const alipayCallback = await request(port, "POST", "/api/v1/webhooks/alipay", receiptFor(hotPayment, "succeeded"));
  assert.equal(alipayCallback.status, 200, JSON.stringify(alipayCallback.body));
  assert.equal(alipayCallback.body.data.status, "succeeded");
  const afterAlipay = await membershipMe(port);
  assert.equal(afterAlipay.items.find(row => row.channel === "hot_food").active, true);
  t.diagnostic("PG membership webhooks wechat=200 alipay=200 membershipActive=true");
});

test("A02-02 PostgreSQL outbox 可见性、排序和游标", async t => {
  const { db, port, server } = await boot(t);
  const q = await quote(port, "hot_food", [
    { skuId: "sku_hot_a_800", quantity: 1 },
    { skuId: "sku_hot_b_800", quantity: 1 }
  ]);
  const created = await create(port, q.quoteId, {}, "outbox-pg-create");
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const prepared = await prepare(port, created.body.data.orderId);
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  const pgPaid = await succeed(port, prepared.body.data.paymentId);
  assert.equal(pgPaid.status, 200, JSON.stringify(pgPaid.body));

  await activateConvenienceMembership(port, "outbox-member-member");
  const noodleQuote = await quote(port, "convenience", [
    { skuId: "shop-noodles::普通桶", quantity: 2 }
  ], { noodleQty: 2 });
  const memberOrder = await create(port, noodleQuote.quoteId, {}, "outbox-member-order");
  assert.equal(memberOrder.status, 200, JSON.stringify(memberOrder.body));
  const memberPay = await prepare(port, memberOrder.body.data.orderId);
  assert.equal(memberPay.status, 200, JSON.stringify(memberPay.body));
  const memberPaid = await succeed(port, memberPay.body.data.paymentId);
  assert.equal(memberPaid.status, 200, JSON.stringify(memberPaid.body));

  await db.query(`UPDATE delivery_tasks SET status='assigned',runner_id='run_demo_001' WHERE channel='convenience';
    INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,payload,dedupe_key,status)
      SELECT 'delivery.claimed','delivery.claimed',1,'delivery_task',id,2,jsonb_build_object('taskId',id),'delivery.claimed','pending'
      FROM delivery_tasks WHERE channel='convenience'`);
  assert.equal(server.h404State.events.length, 0);
  const adminPage = await request(port, "GET", "/api/v1/events/outbox?pageSize=50",
    undefined, auth(ADMIN));
  assert.equal(adminPage.status, 200, JSON.stringify(adminPage.body));
  const all = adminPage.body.data.items;
  assert.equal(new Set(all.map(event => event.eventId)).size, all.length);
  assert.deepEqual(all.map(e => e.eventId), (await db.many(
    "SELECT event_id FROM outbox_events ORDER BY created_at,event_id")).map(e => e.event_id));
  const types = new Set(all.map(event => event.eventType));
  for (const expected of ["membership.activated", "entitlement.updated", "payment.succeeded",
    "merchant.order_created", "merchant.accepted", "print.requested",
    "delivery.task_opened", "delivery.claimed"]) {
    assert.ok(types.has(expected), "missing merged event " + expected);
  }

  const merchantPage = await request(port, "GET", "/api/v1/events/outbox?pageSize=50",
    undefined, auth(MERCHANT_A));
  assert.equal(merchantPage.status, 200, JSON.stringify(merchantPage.body));
  assert.ok(merchantPage.body.data.items.length > 0);
  assert.ok(merchantPage.body.data.items.every(event => event.merchantId === "mer_hot_a"));

  const runnerPage = await request(port, "GET", "/api/v1/events/outbox?pageSize=50",
    undefined, auth(RUNNER));
  assert.equal(runnerPage.status, 200, JSON.stringify(runnerPage.body));
  assert.ok(runnerPage.body.data.items.some(event => event.eventType === "delivery.task_opened"));
  assert.ok(runnerPage.body.data.items.some(event => event.eventType === "delivery.claimed"));
  assert.ok(runnerPage.body.data.items.every(event => event.eventType.startsWith("delivery.")));

  const first = await request(port, "GET", "/api/v1/events/outbox?pageSize=4",
    undefined, auth(ADMIN));
  assert.deepEqual(first.body.data.items.map(event => event.eventId),
    all.slice(0, 4).map(event => event.eventId));
  const cursor = all[2].eventId;
  const next = await request(port, "GET", "/api/v1/events/outbox?afterEventId=" +
    encodeURIComponent(cursor) + "&pageSize=4", undefined, auth(ADMIN));
  assert.deepEqual(next.body.data.items.map(event => event.eventId),
    all.slice(3, 7).map(event => event.eventId));

  const dbCursor = (await db.one(
    "SELECT event_id FROM outbox_events ORDER BY created_at, event_id LIMIT 1"
  )).event_id;
  const dbIndex = all.findIndex(event => event.eventId === dbCursor);
  assert.ok(dbIndex >= 0);
  const afterDb = await request(port, "GET", "/api/v1/events/outbox?afterEventId=" +
    encodeURIComponent(dbCursor) + "&pageSize=4", undefined, auth(ADMIN));
  assert.deepEqual(afterDb.body.data.items.map(event => event.eventId),
    all.slice(dbIndex + 1, dbIndex + 5).map(event => event.eventId));

  const memberCursor = all.find(
    event => event.eventType === "membership.activated"
  ).eventId;
  const memberIndex = all.findIndex(event => event.eventId === memberCursor);
  assert.ok(memberIndex >= 0);
  const afterMember = await request(port, "GET", "/api/v1/events/outbox?afterEventId=" +
    encodeURIComponent(memberCursor) + "&pageSize=4", undefined, auth(ADMIN));
  assert.deepEqual(afterMember.body.data.items.map(event => event.eventId),
    all.slice(memberIndex + 1, memberIndex + 5).map(event => event.eventId));

  const unknownCursor = await request(port, "GET", "/api/v1/events/outbox?afterEventId=evt_missing&pageSize=4",
    undefined, auth(ADMIN));
  assert.deepEqual(unknownCursor.body.data.items.map(event => event.eventId),
    all.slice(0, 4).map(event => event.eventId));
  assert.equal((await db.one("SELECT count(*)::int AS n FROM outbox_events")).n, all.length);
  t.diagnostic("merged outbox admin=" + all.length + " byType merchant=" +
    merchantPage.body.data.items.length + " runner=" + runnerPage.body.data.items.length);
});

test("A02-03 会员订单持久化并预留泡面额度", async t => {
  const { db, port, server } = await boot(t);
  await activateConvenienceMembership(port, "noodle-member");
  const freeQty = [];
  const paidQty = [];
  const serviceFees = [];
  for (let index = 0; index < 4; index += 1) {
    const q = await quote(port, "convenience", [
      { skuId: "shop-noodles::普通桶", quantity: 2 }
    ], { noodleQty: 2 });
    assert.equal(q.memberActive, true);
    freeQty.push(q.noodleFreeQty);
    paidQty.push(q.noodlePaidQty);
    serviceFees.push(q.noodleServiceFeeFen);
    const created = await create(port, q.quoteId, {}, "noodle-order-" + index);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(server.h404State.orders.size, 0);
  }
  assert.deepEqual(freeQty, [2, 2, 1, 0]);
  assert.deepEqual(paidQty, [0, 0, 1, 2]);
  assert.deepEqual(serviceFees, [0, 0, 100, 200]);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM orders")).n, 4);
  const membership = await membershipMe(port);
  assert.equal(membership.items.find(row => row.channel === "convenience").remainingFreeNoodleUses, 0);
  assert.equal(server.h404State.entitlements.size, 0);
  assert.equal((await db.one("SELECT sum(quantity)::int n FROM entitlement_ledger WHERE action='reserve'")).n, 5);
  t.diagnostic("member noodle freeQty=2,2,1,0 paidQty=0,0,1,2 remaining=0 pgOrders=4");
});

test("A02-04 迟到成功与异流水重复成功回调写入对账和待退款记录", async t => {
  const { db, port } = await boot(t);
  const firstQuote = await quote(port, "convenience", [{ skuId: "sku_conv_test_750", quantity: 1 }]);
  const firstOrder = await create(port, firstQuote.quoteId, {}, "late-pay-create");
  const firstPay = await prepare(port, firstOrder.body.data.orderId);
  const failed = await request(port, "POST", "/api/v1/mock/payments/" +
    firstPay.body.data.paymentId + "/fail", {}, auth(CUSTOMER));
  assert.equal(failed.status, 200, JSON.stringify(failed.body));
  const failedPayment = await db.one("SELECT * FROM payments WHERE id = $1", [firstPay.body.data.paymentId]);
  const lateReceipt = receiptFor(failedPayment, "succeeded");
  const late = await request(port, "POST", "/api/v1/webhooks/wechatpay", lateReceipt);
  assert.equal(late.status, 200, JSON.stringify(late.body));
  assert.equal(late.body.data.status, "refund_pending");
  assert.equal(late.body.data.duplicated, false);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payment_reconciliations WHERE payment_id = $1 AND result = 'late'",
    [failedPayment.id])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM refunds WHERE id = $1 AND status = 'refund_pending'",
    [late.body.data.refundId])).n, 1);
  const lateRepeat = await request(port, "POST", "/api/v1/webhooks/wechatpay", lateReceipt);
  assert.equal(lateRepeat.status, 200, JSON.stringify(lateRepeat.body));
  assert.equal(lateRepeat.body.data.duplicated, true);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM refunds WHERE order_id = $1",
    [failedPayment.order_id])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'refund.updated' AND aggregate_id = $1",
    [late.body.data.refundId])).n, 1);

  const secondQuote = await quote(port, "convenience", [{ skuId: "sku_conv_test_750", quantity: 1 }]);
  const secondOrder = await create(port, secondQuote.quoteId, {}, "duplicate-trade-create");
  const secondPay = await prepare(port, secondOrder.body.data.orderId);
  const paid = await succeed(port, secondPay.body.data.paymentId);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const paidPayment = await db.one("SELECT * FROM payments WHERE id = $1", [secondPay.body.data.paymentId]);
  const duplicateReceipt = receiptFor(paidPayment, "succeeded");
  duplicateReceipt.channelTradeNo = "trade_duplicate_a02";
  duplicateReceipt.signature = signature(duplicateReceipt);
  const duplicate = await request(port, "POST", "/api/v1/webhooks/wechatpay", duplicateReceipt);
  assert.equal(duplicate.status, 200, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.data.status, "refund_pending");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payment_reconciliations WHERE payment_id = $1 AND result = 'duplicate'",
    [paidPayment.id])).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM refunds WHERE id = $1 AND status = 'refund_pending'",
    [duplicate.body.data.refundId])).n, 1);
  const duplicateRepeat = await request(port, "POST", "/api/v1/webhooks/wechatpay", duplicateReceipt);
  assert.equal(duplicateRepeat.status, 200, JSON.stringify(duplicateRepeat.body));
  assert.equal(duplicateRepeat.body.data.duplicated, true);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payment_reconciliations WHERE payment_id = $1",
    [paidPayment.id])).n, 1);
  t.diagnostic("late success=200 refund_pending; duplicate trade=200 refund_pending repeated without duplicates");
});

test("A02-05 优惠券折扣按整数分确定性分摊到订单明细", async t => {
  const { db, port } = await boot(t);
  const q = await quote(port, "hot_food", [
    { skuId: "sku_hot_a_800", quantity: 1 },
    { skuId: "sku_hot_b_800", quantity: 1 }
  ], { couponId: "c2" });
  assert.equal(q.discountFen, 200);
  const created = await create(port, q.quoteId, {}, "discount-create");
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const rows = await db.many(
    "SELECT discount_alloc_fen FROM order_items WHERE order_id = $1 ORDER BY discount_alloc_fen",
    [created.body.data.orderId]
  );
  assert.deepEqual(rows.map(row => row.discount_alloc_fen), [100, 100]);
  assert.equal(rows.reduce((sum, row) => sum + row.discount_alloc_fen, 0), 200);
  t.diagnostic("coupon discount=200 item allocations=100,100 sum=200");
});

test("A02-06 下单事务锁定并复核 PostgreSQL 实时价格和门店营业状态", async t => {
  const { db, port } = await boot(t);
  const q = await quote(port, "convenience", [{ skuId: "sku_conv_test_750", quantity: 1 }]);
  await db.query("UPDATE skus SET sale_price_fen = 751 WHERE id = 'sku_conv_test_750'");
  const changed = await create(port, q.quoteId, {}, "live-price-create");
  assert.equal(changed.status, 409, JSON.stringify(changed.body));
  assert.equal(changed.body.code, "QUOTE_CHANGED");

  await db.query("UPDATE skus SET sale_price_fen = 750 WHERE id = 'sku_conv_test_750'");
  await db.query("UPDATE merchants SET business_status = 'paused' WHERE id = 'mer_conv'");
  const closed = await create(port, q.quoteId, {}, "live-status-create");
  assert.equal(closed.status, 400, JSON.stringify(closed.body));
  assert.equal(closed.body.code, "MERCHANT_CLOSED");
  assert.equal((await db.one("SELECT count(*)::int AS n FROM orders")).n, 0);
  t.diagnostic("live sku price mismatch=QUOTE_CHANGED paused merchant=MERCHANT_CLOSED orders=0");
});

test("A02 独立 Node 进程重启后订单、付款记录与 pending outbox 仍可查询", async t => {
  const env = await createTestSchema();
  t.after(() => env.close());
  await migrate(env.pool);
  const written = await runA02Child("write", env.schema);
  assert.ok(written.orderId);
  assert.ok(written.paymentId);
  assert.equal(written.orders, 1);
  assert.equal(written.payments, 1);
  assert.equal(written.pendingEvents, 5);

  const read = await runA02Child("read", env.schema, written.orderId);
  assert.equal(read.orderId, written.orderId);
  assert.equal(read.orderPaymentStatus, "paid");
  assert.equal(read.paymentStatus, "succeeded");
  assert.equal(read.amountFen, 1600);
  assert.equal(read.pendingEvents, 5);
  assert.deepEqual(read.eventTypes, [
    "delivery.task_opened", "merchant.accepted", "merchant.order_created", "payment.succeeded", "print.requested"
  ]);
  assert.equal(read.paymentRecords, 1);
  t.diagnostic("restart child processes: order and payment read back; pending outbox=5");
});
test("A10 支付回调遇同商家取餐码碰撞时换码并完成支付", async t => {
  const { db, port } = await boot(t);
  async function prepareOrder() {
    const q = await quote(port, "hot_food", [{ skuId: "sku_hot_a_800", quantity: 2 }]);
    const created = await create(port, q.quoteId);
    assert.equal(created.status, 200);
    const { orderId } = created.body.data;
    const payment = await prepare(port, orderId);
    assert.equal(payment.status, 200);
    return payment.body.data.paymentId;
  }
  async function pay(paymentId) {
    const response = await succeed(port, paymentId);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const row = await db.one(
      `SELECT m.pickup_code, o.payment_status FROM payments p
       JOIN orders o ON o.id=p.order_id JOIN merchant_orders m ON m.order_id=o.id
       WHERE p.id=$1 AND m.merchant_id='mer_hot_a'`, [paymentId]);
    assert.equal(row.payment_status, "paid");
    assert.match(row.pickup_code, /^P[1-9]\d{5}$/);
    return row.pickup_code;
  }
  const occupied = Number((await pay(await prepareOrder())).slice(1));
  const paymentId = await prepareOrder();
  const fresh = occupied === 999999 ? 100000 : occupied + 1;
  const draws = [occupied, fresh];
  t.mock.method(require("node:crypto"), "randomInt", () => draws.shift());
  assert.equal(await pay(paymentId), "P" + fresh);
  assert.equal(draws.length, 0);
});

test("A10 订单号和支付单号分别遇唯一冲突时重新生成", async t => {
  const { port } = await boot(t);
  const crypto = require("node:crypto");
  const original = crypto.randomBytes;
  const draws = [1, 2, 1, 3, 2, 4];
  t.mock.method(crypto, "randomBytes", (size, ...args) =>
    size === 7 ? Buffer.alloc(size, draws.shift()) : original(size, ...args));
  for (let i = 0; i < 2; i++) {
    const q = await quote(port, "hot_food", [{ skuId: "sku_hot_a_800", quantity: 2 }]);
    const created = await create(port, q.quoteId);
    assert.equal(created.status, 200);
    const payment = await prepare(port, created.body.data.orderId);
    assert.equal(payment.status, 200);
  }
  assert.equal(draws.length, 0);
});
