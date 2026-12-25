"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const { createTestSchema } = require("../checks/isolated_schema");
const { migrate } = require("../migrate");
const { createOrderPersistence, receiptFor } = require("../pg_orders");
const { start } = require("../../mock/server");

const CUSTOMER = "mock-customer-usr_customer_demo";
const ADMIN = "mock-admin-adm_demo";
const SHOP_NOODLES = [{ skuId: "shop-noodles::普通桶", quantity: 2 }];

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
        "X-Request-Id": "req_a03_" + Math.random().toString(16).slice(2)
      }, headers || {}, payload ? { "Content-Length": Buffer.byteLength(payload) } : {})
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
        resolve({ status: res.statusCode, body: json });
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
  return response;
}

async function quoteOk(port, channel, items, extra = {}) {
  const response = await quote(port, channel, items, extra);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}

async function create(port, quoteId, body = {}, key = "ord-" + quoteId) {
  return request(port, "POST", "/api/v1/orders", { quoteId, ...body }, idem(CUSTOMER, key));
}

async function buy(port, channel, key) {
  return request(port, "POST", "/api/v1/membership/purchases", {
    channel, agreed: true
  }, idem(CUSTOMER, key));
}

async function payPurchase(port, purchaseId, payChannel = "wechat_mock") {
  return request(port, "POST", "/api/v1/membership/purchases/" + purchaseId + "/pay", {
    payChannel
  }, idem(CUSTOMER, "pay-" + purchaseId));
}

async function payOrder(port, orderId, payChannel = "wechat_mock") {
  return request(port, "POST", "/api/v1/orders/" + orderId + "/pay", {
    payChannel
  }, idem(CUSTOMER, "pay-" + orderId));
}

async function succeed(port, paymentId) {
  return request(port, "POST", "/api/v1/mock/payments/" + paymentId + "/succeed", {}, auth(CUSTOMER));
}

async function me(port) {
  const response = await request(port, "GET", "/api/v1/membership/me", undefined, auth(CUSTOMER));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}

function channelOf(data, channel) {
  return data.items.find(row => row.channel === channel);
}

function runChild(action, schema, ...args) {
  return execFile(process.execPath, [
    path.join(__dirname, "a03_process.js"), action, schema, ...args
  ], { timeout: 30000 }).then(result => JSON.parse(result.stdout));
}

test("A03 两张月卡独立开通，权益不交叉", async t => {
  const { db, port, server } = await boot(t);
  const hot = await buy(port, "hot_food", "buy-hot");
  assert.equal(hot.status, 200, JSON.stringify(hot.body));
  const hotPay = await payPurchase(port, hot.body.data.purchaseId, "alipay_mock");
  assert.equal((await succeed(port, hotPay.body.data.paymentId)).status, 200);

  const shopQuote = await quoteOk(port, "convenience", [{ skuId: "sku_conv_test_750", quantity: 1 }]);
  assert.equal(shopQuote.memberActive, false);
  assert.equal(shopQuote.deliveryFeeFen, 50);
  assert.equal(shopQuote.totalFen, 800);

  const shop = await buy(port, "convenience", "buy-shop");
  const shopPay = await payPurchase(port, shop.body.data.purchaseId);
  assert.equal((await succeed(port, shopPay.body.data.paymentId)).status, 200);

  const status = await me(port);
  assert.equal(channelOf(status, "hot_food").active, true);
  assert.equal(channelOf(status, "convenience").active, true);
  assert.equal(channelOf(status, "hot_food").remainingFreeNoodleUses, 0);
  assert.equal(channelOf(status, "convenience").remainingFreeNoodleUses, 5);

  const hotMember = await quoteOk(port, "hot_food", [{ skuId: "sku_hot_test_1499", quantity: 1 }]);
  assert.equal(hotMember.memberActive, true);
  assert.equal(hotMember.deliveryFeeFen, 0);
  assert.equal(hotMember.minimumSubtotalFen, 0);

  const shopMember = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1 });
  assert.equal(shopMember.memberActive, true);
  assert.equal(shopMember.deliveryFeeFen, 0);
  assert.equal(shopMember.noodleFreeQty, 1);

  assert.equal((await db.one("SELECT count(*)::int AS n FROM memberships WHERE status = 'active'")).n, 2);
  assert.equal(server.h404State.memberships.size, 0);
  t.diagnostic("independent passes hot=active shop=active remaining=5");
});

test("A03 小卖部 8 元商品加 1 次泡面：普通 950，勾选月卡 1199 且支付后剩 4 次", async t => {
  const { db, port } = await boot(t);
  const normal = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1 });
  assert.equal(normal.subtotalFen, 800);
  assert.equal(normal.deliveryFeeFen, 50);
  assert.equal(normal.noodleServiceFeeFen, 100);
  assert.equal(normal.totalFen, 950);

  const combo = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1, buyPass: true });
  assert.equal(combo.normalTotalFen, 950);
  assert.equal(combo.memberTotalFen, 800);
  assert.equal(combo.passFen, 399);
  assert.equal(combo.totalFen, 1199);
  assert.equal(combo.noodleFreeQty, 1);

  const unchecked = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1, buyPass: false });
  assert.equal(unchecked.totalFen, 950);
  assert.equal(unchecked.memberActive, false);

  const created = await create(port, combo.quoteId, { agreed: true }, "combo-create");
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.data.totalFen, 1199);
  const paid = await succeed(port, (await payOrder(port, created.body.data.orderId)).body.data.paymentId);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const status = await me(port);
  assert.equal(channelOf(status, "convenience").active, true);
  assert.equal(channelOf(status, "convenience").remainingFreeNoodleUses, 4);
  assert.equal((await db.one("SELECT amount_fen FROM payments WHERE order_id = $1",
    [created.body.data.orderId])).amount_fen, 1199);
  t.diagnostic("shop quote normal=950 combo=1199 remaining=4 unchecked=950");
});

test("A03 重复支付回调只开通一次，不重复扣减或重复事件", async t => {
  const { db, port } = await boot(t);
  const combo = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1, buyPass: true });
  const created = await create(port, combo.quoteId, { agreed: true }, "dup-create");
  const paymentId = (await payOrder(port, created.body.data.orderId)).body.data.paymentId;
  const payment = await db.one("SELECT * FROM payments WHERE id = $1", [paymentId]);
  const receipt = receiptFor(payment, "succeeded");
  const callbacks = await Promise.all([
    request(port, "POST", "/api/v1/webhooks/wechatpay", receipt),
    request(port, "POST", "/api/v1/webhooks/wechatpay", receipt),
    request(port, "POST", "/api/v1/webhooks/wechatpay", receipt)
  ]);
  assert.equal(callbacks.filter(row => row.status === 200).length, 3);
  assert.equal(callbacks.filter(row => row.body.data.duplicated === false).length, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM memberships")).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payments WHERE status = 'succeeded'")).n, 1);
  assert.equal((await db.one(
    "SELECT count(*)::int AS n FROM entitlement_ledger WHERE action = 'grant'"
  )).n, 1);
  assert.equal((await db.one(
    "SELECT count(*)::int AS n FROM entitlement_ledger WHERE action = 'reserve'"
  )).n, 1);
  assert.equal((await db.one(
    "SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'membership.activated'"
  )).n, 1);
  assert.equal((await db.one(
    "SELECT count(*)::int AS n FROM outbox_events WHERE event_type = 'payment.succeeded'"
  )).n, 1);
  assert.equal(channelOf(await me(port), "convenience").remainingFreeNoodleUses, 4);
  t.diagnostic("duplicate callbacks activated=1 reserved=1 remaining=4");
});

test("A03 最后一次免费泡面并发下单不能重复核销", async t => {
  const { db, port } = await boot(t);
  const purchased = await buy(port, "convenience", "last-noodle-buy");
  await succeed(port, (await payPurchase(port, purchased.body.data.purchaseId)).body.data.paymentId);
  for (let i = 0; i < 4; i += 1) {
    const q = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1 });
    const created = await create(port, q.quoteId, {}, "drain-" + i);
    assert.equal(created.status, 200, JSON.stringify(created.body));
  }
  assert.equal(channelOf(await me(port), "convenience").remainingFreeNoodleUses, 1);

  const q1 = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1 });
  const q2 = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1 });
  const [a, b] = await Promise.all([
    create(port, q1.quoteId, {}, "race-a"),
    create(port, q2.quoteId, {}, "race-b")
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const failed = a.status === 409 ? a : b;
  assert.equal(failed.body.code, "ENTITLEMENT_CHANGED");
  assert.equal(channelOf(await me(port), "convenience").remainingFreeNoodleUses, 0);
  assert.equal((await db.one(
    "SELECT COALESCE(sum(quantity),0)::int AS n FROM entitlement_ledger WHERE action = 'reserve'"
  )).n, 5);
  t.diagnostic("concurrent last noodle winner=1 reserved=5 remaining=0");
});

test("A03 同一业务合购月卡与独立购买并发只成功一笔", async t => {
  const { db, port } = await boot(t);
  const combo = await quoteOk(port, "hot_food", [
    { skuId: "sku_hot_a_800", quantity: 1 },
    { skuId: "sku_hot_b_800", quantity: 1 }
  ], { buyPass: true });
  const [created, purchased] = await Promise.all([
    create(port, combo.quoteId, { agreed: true }, "race-combo"),
    buy(port, "hot_food", "race-buy")
  ]);
  const wins = [created, purchased].filter(row => row.status === 200);
  const losses = [created, purchased].filter(row => row.status === 409);
  assert.equal(wins.length, 1, JSON.stringify({ created, purchased }));
  assert.equal(losses.length, 1, JSON.stringify({ created, purchased }));
  assert.equal(losses[0].body.code, "PAYMENT_PENDING");
  assert.equal((await db.one(
    "SELECT count(*)::int AS n FROM membership_purchases WHERE payment_status = 'unpaid'"
  )).n, 1);
  t.diagnostic("combined vs standalone race winner=1 PAYMENT_PENDING");
});

test("A03 会员状态变化后旧报价失效", async t => {
  const { port } = await boot(t);
  const stale = await quoteOk(port, "hot_food", [
    { skuId: "sku_hot_a_800", quantity: 1 },
    { skuId: "sku_hot_b_800", quantity: 1 }
  ]);
  assert.equal(stale.memberActive, false);
  const purchased = await buy(port, "hot_food", "stale-buy");
  await succeed(port, (await payPurchase(port, purchased.body.data.purchaseId)).body.data.paymentId);
  const created = await create(port, stale.quoteId, {}, "stale-create");
  assert.equal(created.status, 409, JSON.stringify(created.body));
  assert.equal(created.body.code, "QUOTE_CHANGED");
  t.diagnostic("stale quote after membership activation=QUOTE_CHANGED");
});

test("A03 未使用会员可退款并撤销权益，已使用进入人工审核", async t => {
  const { db, port } = await boot(t);
  const unused = await buy(port, "hot_food", "unused-buy");
  await succeed(port, (await payPurchase(port, unused.body.data.purchaseId, "alipay_mock")).body.data.paymentId);
  const unusedRefund = await request(port, "POST",
    "/api/v1/membership/purchases/" + unused.body.data.purchaseId + "/refund",
    { reason: "未使用退款" }, idem(CUSTOMER, "unused-refund"));
  assert.equal(unusedRefund.status, 200, JSON.stringify(unusedRefund.body));
  assert.equal(unusedRefund.body.data.status, "refund_pending");
  assert.equal(unusedRefund.body.data.review, false);
  const unusedApprove = await request(port, "POST",
    "/api/v1/admin/refunds/" + unusedRefund.body.data.refundId + "/approve",
    { reason: "隔离环境核对" }, idem(ADMIN, "unused-approve"));
  assert.equal(unusedApprove.status, 200, JSON.stringify(unusedApprove.body));
  assert.equal(channelOf(await me(port), "hot_food").active, false);
  assert.equal((await db.one("SELECT status FROM memberships WHERE channel = 'hot_food'")).status, "refunded");

  const combo = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1, buyPass: true });
  const order = await create(port, combo.quoteId, { agreed: true }, "used-create");
  await succeed(port, (await payOrder(port, order.body.data.orderId)).body.data.paymentId);
  const usedRefund = await request(port, "POST",
    "/api/v1/membership/purchases/" + order.body.data.membershipPurchaseId + "/refund",
    { reason: "已使用退款" }, idem(CUSTOMER, "used-refund"));
  assert.equal(usedRefund.status, 200, JSON.stringify(usedRefund.body));
  assert.equal(usedRefund.body.data.status, "pending_review");
  assert.equal(usedRefund.body.data.review, true);
  const missingReason = await request(port, "POST",
    "/api/v1/admin/refunds/" + usedRefund.body.data.refundId + "/approve",
    {}, idem(ADMIN, "used-approve-missing"));
  assert.equal(missingReason.status, 400, JSON.stringify(missingReason.body));
  const reservedBlock = await request(port, "POST",
    "/api/v1/admin/refunds/" + usedRefund.body.data.refundId + "/approve",
    { reason: "仍有在途预留" }, idem(ADMIN, "used-approve-reserved"));
  assert.equal(reservedBlock.status, 409, JSON.stringify(reservedBlock.body));

  const merchantOrders = await request(port, "GET", "/api/v1/merchant/orders", undefined,
    auth("mock-merchant-mer_conv"));
  const ready = await request(port, "POST",
    "/api/v1/merchant/orders/" + merchantOrders.body.data.items[0].merchantOrderId + "/ready",
    {}, idem("mock-merchant-mer_conv", "ready-used"));
  assert.equal(ready.status, 200, JSON.stringify(ready.body));
  const usedApprove = await request(port, "POST",
    "/api/v1/admin/refunds/" + usedRefund.body.data.refundId + "/approve",
    { reason: "已人工核对已使用权益" }, idem(ADMIN, "used-approve"));
  assert.equal(usedApprove.status, 200, JSON.stringify(usedApprove.body));
  assert.equal(channelOf(await me(port), "convenience").active, false);
  assert.equal((await db.one(
    "SELECT status FROM refunds WHERE id = $1", [usedRefund.body.data.refundId]
  )).status, "succeeded");
  t.diagnostic("unused refund=refund_pending used refund=pending_review approved");
});

test("A03 PostgreSQL 模式下会员、订单、支付和免费次数均不回退内存", async t => {
  const { db, port, server } = await boot(t);
  const combo = await quoteOk(port, "convenience", SHOP_NOODLES, { noodleQty: 1, buyPass: true });
  const created = await create(port, combo.quoteId, { agreed: true }, "nfallback-create");
  const paymentId = (await payOrder(port, created.body.data.orderId)).body.data.paymentId;
  await succeed(port, paymentId);

  assert.equal(server.h404State.memberships.size, 0);
  assert.equal(server.h404State.membershipPurchases.size, 0);
  assert.equal(server.h404State.orders.size, 0);
  assert.equal(server.h404State.payments.size, 0);
  assert.equal(server.h404State.entitlements.size, 0);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM memberships")).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM orders")).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM payments")).n, 1);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM entitlement_ledger")).n >= 2, true);
  assert.equal(channelOf(await me(port), "convenience").remainingFreeNoodleUses, 4);
  t.diagnostic("zero memory fallback memberships=0 orders=0 payments=0 entitlements=0");
});

test("A03 独立 Node 进程重启后会员、合单、支付、额度和 pending outbox 仍可查询", async t => {
  const env = await createTestSchema();
  t.after(() => env.close());
  await migrate(env.pool);
  const written = await runChild("write", env.schema);
  assert.equal(written.memberships, 1);
  assert.equal(written.purchases, 1);
  assert.equal(written.orders, 1);
  assert.equal(written.payments, 1);
  assert.equal(written.remaining, 4);
  assert.ok(written.pendingEvents > 0);

  const read = await runChild("read", env.schema, written.orderId);
  assert.equal(read.orderId, written.orderId);
  assert.equal(read.orderPaymentStatus, "paid");
  assert.equal(read.totalFen, 1199);
  assert.equal(read.passFen, 399);
  assert.equal(read.paymentStatus, "succeeded");
  assert.equal(read.amountFen, 1199);
  assert.equal(read.membershipActive, true);
  assert.equal(read.remaining, 4);
  assert.equal(read.membershipStatus, "active");
  assert.equal(read.memberships, 1);
  assert.equal(read.purchases, 1);
  assert.equal(read.payments, 1);
  assert.equal(read.pendingEvents, written.pendingEvents);
  assert.equal(Date.parse(read.expiresAt) - Date.parse(read.startAt), 2592000000);
  t.diagnostic("restart preserved membership remaining=4 combined payment=1199 pending outbox=" +
    read.pendingEvents);
});
