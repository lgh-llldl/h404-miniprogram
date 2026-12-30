"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./workbench_server");
const { createOrderPersistence } = require("../pg_orders");
const a = "mock-merchant-mer_hot_a",
  b = "mock-merchant-mer_hot_b",
  customer = "mock-customer-usr_customer_demo",
  admin = "mock-admin-adm_demo";
const settings = "/merchant/settings";
async function fixture(t) {
  const ctx = await setup(t);
  const { api, db } = ctx;
  const mode = (acceptMode, user = a, key, status = 200) =>
    api(user, settings + "/accept-mode", { acceptMode, merchantId: "mer_hot_a", ...(user === admin ? { expectedVersion: 2, reason: "test" } : {}) }, status, "PATCH", key);
  async function prepare(cross = false, buyer = customer, addressId = "addr_demo_001") {
    const { quoteId } = await api(buyer, "/checkout/quote", {
      addressId,
      channel: "hot_food",
      items: (cross ? ["a", "b"] : ["a"]).map((x) => ({ skuId: "sku_hot_" + x + "_800", quantity: 2 })),
    });
    const { orderId } = await api(buyer, "/orders", { quoteId });
    const { paymentId } = await api(buyer, "/orders/" + orderId + "/pay", { payChannel: "wechat_mock" });
    return async (readBack = true) => {
      await api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
      if (!readBack) return;
      return db.many("SELECT * FROM merchant_orders WHERE order_id=$1 ORDER BY merchant_id", [orderId]);
    };
  }
  const count = async (table, filter = "true") =>
    (await db.one("SELECT count(*)::int n FROM " + table + " WHERE " + filter)).n;
  const act = (m, action, status = 200, user = a, body = {}, key) =>
    api(user, "/merchant/orders/" + m.id + "/" + action, body, status, "POST", key);
  return { ...ctx, mode, prepare, count, act };
}
test("A06 mode replay, manual backlog, restart, authorization and privacy", async (t) => {
  const { api, db, mode, prepare, act, restart, count } = await fixture(t);
  assert.equal((await api(a, settings)).acceptMode, "auto");
  await mode("bad", a, null, 400);
  const manual = await mode("manual", a, "mode1");
  assert.deepEqual(await mode("manual", a, "mode1"), manual);
  await restart();
  assert.equal((await api(a, settings)).acceptModeVersion, 2);
  const [m] = await (await prepare())();
  assert.equal(m.kitchen_status, "pending");
  await mode("auto", admin);
  for (const user of [b, admin, customer, "mock-runner-run_demo_001", null])
    await act(m, "accept", user ? 403 : 401, user, { merchantId: m.merchant_id, role: "merchant" });
  await act(m, "ready", 409);
  const accept = () => act(m, "accept", 200, a, {}, "same");
  const [first, second] = await Promise.all([accept(), accept()]);
  assert.deepEqual(first, second);
  await act(m, "reject", 409, a, { reason: "test" });
  const ready = await act(m, "ready");
  await restart();
  assert.deepEqual(await accept(), first);
  const list = await api(a, "/merchant/orders");
  assert.equal(list.items[0].kitchenStatus, "ready");
  assert.doesNotMatch(
    JSON.stringify([list, ready, first, manual, await api(a, settings)]),
    /phone|building|roomNo|bedNo|contactName|deliveryCode|address/i,
  );
  assert.equal(await count("audit_logs", "action='merchant.accept_mode_changed'"), 2);
  assert.equal(await count("outbox_events", "event_type='print.requested'"), 1);
  await db.query("UPDATE merchant_members SET active=false WHERE merchant_id='mer_hot_a'");
  await act(m, "ready", [401, 403]);
});
test("A06 auto acceptance, repeated callback and concurrent capacity", async (t) => {
  const { prepare, count, db, act, api } = await fixture(t);
  await api(admin, "/admin/merchants", {expectedVersion:1, id:"mer_hot_a", capacity:1, reason:"test"});
  const { token } = await api(null, "/auth/wechat", { code: "second-buyer" });
  const { addressId } = await api(token, "/addresses", {
    buildingId: "building_demo_001",
    roomNo: "678",
    bedLabel: "B",
    contactName: "Tester",
    contactPhone: "13000000000",
  });
  const pay = await prepare(),
    other = await prepare(false, token, addressId);
  await Promise.all([pay(), other()]);
  await pay();
  assert.equal(await count("merchant_orders", "kitchen_status='accepted'"), 1);
  assert.equal(await count("escalation_tasks", "stage='capacity'"), 1);
  for (const type of ["merchant.accepted", "print.requested", "delivery.task_opened"])
    assert.equal(await count("outbox_events", "event_type='" + type + "'"), 1);
  const q = await api(customer, "/checkout/quote", {
    addressId: "addr_demo_001",
    channel: "hot_food",
    items: [{ skuId: "sku_hot_a_800", quantity: 2 }],
  });
  await api(customer, "/orders", { quoteId: q.quoteId }, 400);
  const pending = await db.one("SELECT * FROM merchant_orders WHERE kitchen_status='pending'");
  await act(pending, "accept", 409);
  await act(await db.one("SELECT * FROM merchant_orders WHERE kitchen_status='accepted'"), "ready");
  await act(pending, "accept");
});
test("A06 paused, closed, sold out and unavailable product stay paid", async (t) => {
  const { prepare, count, db, act } = await fixture(t);
  for (const [table, field, value] of [
    ["merchants", "business_status", "paused"],
    ["merchants", "business_status", "closed"],
    ["skus", "status", "sold_out"],
    ["products", "status", "off_sale"],
  ]) {
    const pay = await prepare();
    await db.query("UPDATE " + table + " SET " + field + "=$1", [value]);
    const [m] = await pay();
    assert.equal(m.kitchen_status, "pending");
    await act(m, "accept", 409);
    await db.query("UPDATE " + table + " SET " + field + "=$1", [field === "status" ? "on_sale" : "open"]);
  }
  assert.equal(await count("orders", "payment_status='paid'"), 4);
  assert.equal(await count("escalation_tasks", "stage IN ('closed','sold_out')"), 4);
  assert.equal(await count("outbox_events", "event_type='merchant.accept_paused'"), 4);
  assert.equal(await count("outbox_events", "event_type='print.requested'"), 0);
});
test("A06 cross-store progress, single dispatch, rejection coordination", async (t) => {
  const { prepare, db, mode, act, count } = await fixture(t);
  await mode("manual", b);
  const [x, y] = await (await prepare(true))();
  const state = async () =>
    (await db.one("SELECT fulfillment_status s FROM orders WHERE id=$1", [x.order_id])).s;
  await act(y, "accept", 403);
  await act(x, "ready");
  assert.equal(await state(), "preparing");
  assert.equal(await count("delivery_tasks"), 0);
  await act(y, "accept", 200, b);
  assert.equal(await count("delivery_tasks"), 1);
  await act(y, "ready", 200, b);
  assert.equal(await state(), "ready");
  assert.equal(await count("delivery_items"), 2);
  const [z, w] = await (await prepare(true))();
  await act(w, "reject", 400, b, { reason: " " });
  assert.equal((await act(w, "reject", 200, b, { reason: "缺货" })).kitchenStatus, "rejected");
  await act(w, "accept", 409, b);
  await act(z, "ready");
  assert.equal(await count("escalation_tasks", "stage='rejected'"), 1);
  assert.equal(await count("delivery_tasks"), 1);
  assert.equal(await count("refunds"), 0);
});
test("A06 outbox rollback and competing decisions", async (t) => {
  const { mode, prepare, act, db, count } = await fixture(t);
  await mode("manual");
  const [m] = await (await prepare())();
  const snapshot = () =>
    Promise.all(["audit_logs", "status_history", "outbox_events", "idempotency_keys"].map((x) => count(x)));
  const before = await snapshot();
  await db.query(
    "ALTER TABLE outbox_events ADD CONSTRAINT injected CHECK(event_type<>'print.requested') NOT VALID",
  );
  await act(m, "accept", 500);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await count("merchant_orders", "kitchen_status='pending'"), 1);
  await db.query("ALTER TABLE outbox_events DROP CONSTRAINT injected");
  const results = await Promise.all(
    ["accept", "accept", "reject"].map((action) => act(m, action, [200, 409], a, { reason: "缺货" })),
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await count("outbox_events", "event_type IN ('merchant.accepted','merchant.rejected')"), 1);
  assert.equal(
    await count("outbox_events", "event_type='print.requested'"),
    await count("merchant_orders", "kitchen_status='accepted'"),
  );
});
test("A06 configurable timeout sweep and refund exclusion", async (t) => {
  const { mode, prepare, act, db, count, api } = await fixture(t);
  await api(admin, "/admin/merchants", {expectedVersion:1, id:"mer_hot_a", acceptMode:"manual", reason:"test"});
  await api(admin, "/admin/pricing", {channel:"hot_food", expectedRevision:1, changes:{deliveryFeeFen:90}, reason:"test"});
  const [m] = await (await prepare())();
  assert.equal(m.kitchen_status,"pending");
  const sweep = createOrderPersistence({ db }).sweepMerchantAcceptTimeouts;
  await db.query("UPDATE merchant_orders SET created_at=now()-interval '2 hours'");
  assert.equal(await sweep(), 0);
  await db.query(`INSERT INTO business_config(config_key,scope_type,value_type,value_int,revision,effective_at)
 VALUES('merchant_accept_timeout_seconds','global','int',60,1,now())`);
  await Promise.all([sweep(), sweep()]);
  assert.equal(await sweep(), 0);
  assert.equal(await count("escalation_tasks", "stage='timeout'"), 1);
  assert.equal(await count("outbox_events", "event_type='merchant.timeout'"), 1);
  await api(customer, "/orders/" + m.order_id + "/refund", { reason: "test" });
  await act(m, "accept", 409);
  assert.equal(await count("escalation_tasks", "status='pending'"), 0);
});
test("A06 refund and merchant acceptance serialize on parent", async (t) => {
  const { api, prepare, mode, act, db, count } = await fixture(t);
  await mode("manual");
  const [m] = await (await prepare())();
  const [accepted] = await Promise.all([
    act(m, "accept", [200, 409]),
    api(customer, "/orders/" + m.order_id + "/refund", { reason: "test" }),
  ]);
  const order = await db.one("SELECT payment_status FROM orders WHERE id=$1", [m.order_id]);
  assert.equal(order.payment_status, accepted ? "refund_pending" : "refunded");
  assert.equal(await count("outbox_events", "event_type='print.requested'"), accepted ? 1 : 0);
  await act(m, "accept", 409);
});

test("A06 default Mock settings remain in memory", async (t) => {
  const previous = process.env.H404_DB_MODE;
  delete process.env.H404_DB_MODE;
  t.after(() => {
    if (previous !== undefined) process.env.H404_DB_MODE = previous;
  });
  const server = await require("../../mock/server").start(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.equal(server.h404Persistence, null);
  const url = "http://127.0.0.1:" + server.address().port + "/api/v1" + settings;
  const headers = { authorization: "Bearer " + a, "idempotency-key": "mock-mode", "content-type": "application/json" };
  const get = async () => (await (await fetch(url, { headers })).json()).data.acceptMode;
  assert.equal(await get(), "auto");
  const response = await fetch(url + "/accept-mode", { method: "PATCH", headers, body: JSON.stringify({acceptMode:"manual"}) });
  assert.equal(response.status, 200);
  assert.equal(await get(), "manual");
});

for (const change of ["revoke", "binding"]) {
  test("A06 queued merchant request after " + change, async (t) => {
    const { db, api, mode, prepare, act } = await fixture(t);
    await mode("manual", a, "old");
    const [m] = await (await prepare())();
    const { version } = (await api(admin, "/admin/staff")).items.find(r => r.id === "demo_mer_hot_a");
    let review, write;
    await db.withTransaction(async tx => {
      await tx.query("SELECT id FROM users WHERE id='usr_mer_hot_a' FOR UPDATE");
      review = api(admin, "/admin/roles/demo_mer_hot_a/" + change, { expectedVersion: version, reason: "test", merchantId: "mer_hot_b" });
      await queued(tx, 1);
      write = change === "binding" ? mode("manual", a, "old", 403) : act(m, "accept", 403);
      await queued(tx, 2);
    });
    await Promise.all([review, write]);
    assert.equal((await db.one("SELECT kitchen_status FROM merchant_orders")).kitchen_status, "pending");
  });
}

test("A06 rejection prevents ready in either sequence and all rejected is exceptional", async t => {
  const { db, mode, prepare, act, count } = await fixture(t);
  await mode("manual", b);
  for (const sequence of ["ready-first", "reject-first", "pending-first", "all"]) {
    if (sequence === "all" || sequence === "pending-first") await mode("manual");
    const [x,y] = await (await prepare(true))();
    if (sequence === "ready-first") await act(x, "ready");
    await act(y, "reject", 200, b, { reason: "缺货" });
    const pending = sequence === "pending-first" || sequence === "all";
    assert.equal((await db.one("SELECT fulfillment_status FROM orders WHERE id=$1", [x.order_id])).fulfillment_status,
      pending ? "paid" : "preparing");
    if (sequence === "pending-first") await act(x, "accept");
    if (sequence === "reject-first") await act(x, "ready");
    if (sequence === "all") await act(x, "reject", 200, a, { reason: "缺货" });
    const order = await db.one("SELECT fulfillment_status FROM orders WHERE id=$1", [x.order_id]);
    assert.equal(order.fulfillment_status, sequence === "all" ? "exception" : "preparing");
  }
  assert.equal(await count("delivery_tasks"), 0);
});

test("A05/A06 paid manual order, durable delivery details and runner ready scope", async t => {
  const { api, db, mode, prepare, act, restart } = await fixture(t);
  await mode("manual");
  const [m] = await (await prepare())();
  const path = "/orders/" + m.order_id;
  const runner = "mock-runner-run_demo_001";
  async function check(id, status) {
    const order = await api(customer, path);
    assert.equal(order.paymentStatus, "paid");
    assert.deepEqual([order.deliveryTaskId, order.deliveryStatus], [id, status]);
  }
  assert.equal(m.kitchen_status, "pending");
  await api(runner, path, null, 403);
  await check(null, null);
  await act(m, "accept");
  const { id } = await db.one("SELECT id FROM delivery_tasks");
  await check(id, "unassigned");
  await act(m, "ready");
  const ready = async (user = runner) => (await api(user, "/events/outbox")).items.filter(e => e.eventType === "merchant.ready");
  assert.deepEqual(await ready(), []);
  await db.query("UPDATE delivery_tasks SET runner_id='run_demo_001',status='assigned'");
  await restart();
  await check(id, "assigned");
  assert.deepEqual((await ready()).map(e => e.data), [{
    merchantOrderId: m.id, orderId: m.order_id, merchantId: m.merchant_id, channel: m.channel, kitchenStatus: "ready"
  }]);
  assert.deepEqual(await ready("mock-runner-run_demo_002"), []);
  await db.query("UPDATE delivery_tasks SET status='cancelled'");
  await check(id, "cancelled");
  assert.deepEqual(await ready(), []);
});

test("A06 delivery.task_opened matches memory Mock fields and types", async t => {
  const { api, prepare, db } = await fixture(t);
  await db.query("UPDATE runner_trip_fee_tiers SET reward_fen=reward_fen+1 WHERE order_count=1");
  await (await prepare())();
  const opened = events => events.items.find(e => e.eventType === "delivery.task_opened").data;
  const pg = opened(await api(admin, "/events/outbox"));
  const tier = await db.one(`SELECT reward_fen FROM runner_trip_fee_tiers JOIN orders USING(channel,pricing_revision)
    WHERE order_count=1`);
  assert.equal(pg.quotedRewardFen, tier.reward_fen);
  assert.equal(pg.tripOrderCount, 1);
  const previous = process.env.H404_DB_MODE;
  delete process.env.H404_DB_MODE;
  t.after(() => { if (previous !== undefined) process.env.H404_DB_MODE = previous; });
  const server = await require("../../mock/server").start(0);
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function mock(path, body, actor = body ? customer : admin) {
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1" + path, {
      method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers: { authorization: "Bearer " + actor, "content-type": "application/json",
        "idempotency-key": require("node:crypto").randomUUID() }
    });
    const result = await res.json();
    assert.equal(res.status, 200, JSON.stringify(result));
    return result.data;
  }
  const { quoteId } = await mock("/checkout/quote", { channel: "hot_food", addressId: "addr_demo_001",
    items: [{ skuId: "sku_hot_a_800", quantity: 2 }] });
  const { orderId } = await mock("/orders", { quoteId, remark: "少辣，房间：５０２，宿舍：５０２室，备用联系138~0000~1234，138.0000.1234，１３８００００１２３４，138_0000_1234，138/0000·1234，备用联系138、0000、1234，备用联系138*0000*1234，联系010☀1234、5678，12:30送到，2份，8.00元" });
  const { paymentId } = await mock("/orders/" + orderId + "/pay", { payChannel: "wechat_mock" });
  await mock("/mock/payments/" + paymentId + "/succeed", {});
  const list = await mock("/merchant/orders", undefined, a);
  for (const view of [list.items.find(item => item.orderId === orderId), await mock("/orders/" + orderId, undefined, a)])
    assert.equal(view.items[0].remark, "少辣，房间：***，宿舍：***，备用联系***，***，***，***，***，备用联系***，备用联系***，联系***，12:30送到，2份，8.00元");
  const types = data => Object.fromEntries(Object.entries(data).map(([k,v]) => [k, typeof v]));
  assert.deepEqual(types(pg), types(opened(await mock("/events/outbox"))));
});

async function queued(tx, n) {
  for (let i = 0; i < 150; i++) {
    const { total } = await tx.one(`WITH RECURSIVE blocked(pid) AS (
      SELECT pg_backend_pid()
      UNION SELECT l.pid FROM pg_locks l JOIN blocked b ON b.pid=ANY(pg_blocking_pids(l.pid))
      WHERE NOT l.granted
    ) SELECT (count(*)-1)::int total FROM blocked`);
    if (total >= n) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("expected blocked transactions: " + n);
}

const cart = { channel: "hot_food", addressId: "addr_demo_001",
  items: [{ skuId: "sku_hot_a_800", quantity: 2 }] };

for (const policy of ["manual", "auto"]) {
  test("A06 expiry release queued before " + policy + " acceptance", async t => {
    const { api, db, mode, prepare, act, count } = await fixture(t);
    if (policy === "manual") await mode(policy);
    const { token } = await api(null, "/auth/wechat", { code: "other" });
    const { addressId } = await api(token, "/addresses", {
      buildingId: "building_demo_001", roomNo: "678", bedLabel: "B",
      contactName: "Tester", contactPhone: "13000000000",
    });
    const pay = await prepare(false, token, addressId);
    const pending = policy === "manual" && (await pay())[0];
    await prepare();
    const { quoteId } = await api(customer, "/checkout/quote", cart);
    await db.query(`UPDATE quotes SET expires_at=now()-interval '1 minute'
      WHERE id IN (SELECT quote_id FROM orders WHERE customer_id='usr_customer_demo')`);
    let submit, accept;
    await db.withTransaction(async tx => {
      await tx.query("SELECT id FROM skus WHERE id='sku_hot_a_800' FOR UPDATE");
      submit = api(customer, "/orders", { quoteId });
      await queued(tx, 1);
      accept = pending ? act(pending, "accept") : pay(false);
      await queued(tx, 2);
    });
    await Promise.all([submit, accept]);
    assert.equal(await count("inventory_reservations", "status='released'"), 1);
    assert.equal(await count("merchant_orders", "kitchen_status='accepted'"), 1);
  });
}

test("A06 shared customer and merchant key serializes before user lock", async t => {
  const { db, api, url } = await fixture(t);
  await db.query(`UPDATE user_roles SET user_id='usr_customer_demo' WHERE id='demo_mer_hot_a';
    UPDATE merchant_members SET user_id='usr_customer_demo' WHERE merchant_id='mer_hot_a'`);
  const { quoteId } = await api(customer, "/checkout/quote", cart);
  let submit, change;
  await db.withTransaction(async tx => {
    await tx.query("SELECT id FROM users WHERE id='usr_customer_demo' FOR SHARE");
    submit = api(customer, "/orders", { quoteId }, 200, "POST", "shared");
    await queued(tx, 1);
    change = fetch(url() + settings + "/accept-mode", {
      method: "PATCH", body: JSON.stringify({ acceptMode: "manual" }),
      headers: { authorization: "Bearer " + a, "content-type": "application/json", "idempotency-key": "shared" }
    });
    await queued(tx, 2);
  });
  const [, response] = await Promise.all([submit, change]);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "IDEMPOTENCY_CONFLICT");
});

test("A06 runner recovers ready suborders behind cursor on assignment", async t => {
  const { db, api, prepare, act } = await fixture(t);
  const [m] = await (await prepare(true))();
  await act(m, "ready");
  const runner = "mock-runner-run_demo_001";
  const path = "/orders/" + m.order_id;
  assert.equal((await api(runner, path)).readyMerchantOrderIds, undefined);
  await api(runner, "/events/outbox");
  await (await prepare())();
  const cursor = (await api(runner, "/events/outbox")).items.at(-1);
  assert.notEqual(cursor.data.orderId, m.order_id);
  await db.query("UPDATE delivery_tasks SET runner_id='run_demo_001',status='assigned' WHERE order_id=$1", [m.order_id]);
  assert.deepEqual((await api(runner, "/events/outbox?afterEventId=" + cursor.eventId)).items.map(e => e.eventType), ["delivery.task_updated"]);
  assert.deepEqual((await api(runner, path)).readyMerchantOrderIds, [m.id]);
  await api("mock-runner-run_demo_002", path, null, 403);
});

test("A06 noodle ready rolls back, consumes once across retries and survives approved refund", async t => {
  const { api, db, act } = await fixture(t);
  const merchant = "mock-merchant-mer_conv";
  async function pay(path) {
    const { paymentId } = await api(customer, path + "/pay", { payChannel: "wechat_mock" });
    await api(customer, "/mock/payments/" + paymentId + "/succeed", {});
  }
  const pass = await api(customer, "/membership/purchases", { channel: "convenience", agreed: true });
  await pay("/membership/purchases/" + pass.purchaseId);
  const { quoteId } = await api(customer, "/checkout/quote", {
    channel: "convenience", addressId: "addr_demo_001", noodleQty: 1,
    items: [{ skuId: "shop-noodles::普通桶", quantity: 2 }],
  });
  const { orderId } = await api(customer, "/orders", { quoteId });
  await pay("/orders/" + orderId);
  const m = await db.one("SELECT * FROM merchant_orders WHERE order_id=$1", [orderId]);
  const ledger = () => db.many(
    "SELECT action,quantity FROM entitlement_ledger WHERE order_id=$1 AND quantity>0 ORDER BY action", [orderId]);
  const reserved = [{ action: "reserve", quantity: 1 }];
  const consumed = [{ action: "consume", quantity: 1 }, ...reserved];
  assert.deepEqual(await ledger(), reserved);
  await db.query("ALTER TABLE outbox_events ADD CONSTRAINT injected CHECK(event_type<>'merchant.ready') NOT VALID");
  const ready = (status, key = "noodle-ready") => act(m, "ready", status, merchant, {}, key);
  await ready(500);
  assert.deepEqual(await ledger(), reserved);
  assert.equal((await db.one("SELECT kitchen_status FROM merchant_orders WHERE id=$1", [m.id])).kitchen_status, "accepted");
  await db.query("ALTER TABLE outbox_events DROP CONSTRAINT injected");
  const result = await ready(200);
  assert.deepEqual(await ledger(), consumed);
  assert.deepEqual(await ready(200), result);
  await ready(409, "duplicate-ready");
  assert.deepEqual(await ledger(), consumed);
  const r = await api(customer, "/orders/" + orderId + "/refund", { reason: "test" });
  const approved = await api(admin, "/admin/refunds/" + r.refundId + "/approve", { reason: "模拟审核" });
  assert.equal(approved.status, "succeeded");
  assert.deepEqual(await ledger(), consumed);
});

test("A06 refund stop events roll back and are scoped to each store", async t => {
  const { api, db, prepare, count } = await fixture(t);
  const stores = await (await prepare(true))();
  const r = await api(customer, "/orders/" + stores[0].order_id + "/refund", { reason: "test" });
  const approve = status => api(admin, "/admin/refunds/" + r.refundId + "/approve", { reason: "test" }, status);
  await db.query(`ALTER TABLE outbox_events ADD CONSTRAINT injected CHECK
    (event_type<>'order.cancelled' OR merchant_id<>'mer_hot_b') NOT VALID`);
  await approve(500);
  await db.query("ALTER TABLE outbox_events DROP CONSTRAINT injected");
  assert.equal(await count("merchant_orders", "kitchen_status='cancelled'"), 0);
  assert.equal(await count("status_history", "to_status='cancelled'"), 0);
  assert.equal(await count("outbox_events", "event_type='order.cancelled'"), 0);
  await db.query(`ALTER TABLE audit_logs ADD CONSTRAINT injected CHECK
    (action<>'merchant_order.cancelled' OR business_id<>'${stores[1].id}') NOT VALID`);
  await approve(500);
  await db.query("ALTER TABLE audit_logs DROP CONSTRAINT injected");
  assert.equal(await count("refunds", "status='pending'"), 1);
  assert.equal(await count("orders", "payment_status='refund_pending'"), 1);
  assert.equal(await count("merchant_orders", "kitchen_status='cancelled'"), 0);
  assert.equal(await count("status_history", "to_status='cancelled'"), 0);
  assert.equal(await count("outbox_events", "event_type='order.cancelled'"), 0);
  assert.equal(await count("audit_logs", "action='merchant_order.cancelled'"), 0);
  await approve(200);
  await approve(200);
  const audits = await db.many(`SELECT business_id,before_diff,after_diff,request_id FROM audit_logs
    WHERE action='merchant_order.cancelled' ORDER BY business_id`);
  const { request_id } = await db.one("SELECT request_id FROM audit_logs WHERE action='refund.approve'");
  assert.ok(request_id);
  assert.deepEqual(audits, stores.sort((x,y) => x.id < y.id ? -1 : 1).map(m => ({
    business_id: m.id, before_diff: { kitchenStatus: m.kitchen_status },
    after_diff: { kitchenStatus: "cancelled", refundId: r.refundId }, request_id
  })));
  stores.sort((x,y) => x.merchant_id.localeCompare(y.merchant_id));
  for (const [i, actor] of [a, b, "mock-merchant-mer_conv"].entries()) {
    const events = (await api(actor, "/events/outbox")).items.filter(e => e.eventType === "order.cancelled");
    const m = stores[i];
    assert.deepEqual(events.map(e => e.data), m ? [{ orderId: m.order_id, merchantId: m.merchant_id,
      merchantOrderId: m.id, kitchenStatus: "cancelled" }] : []);
    if (m) assert.equal((await db.one("SELECT entity_id FROM status_history WHERE event_id=$1 AND to_status='cancelled'",
      [events[0].eventId])).entity_id, m.id);
  }
});
