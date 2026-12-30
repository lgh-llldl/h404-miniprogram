"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { openJournal } = require("../journal");
const { sandbox, sample, user, evidence } = require("./helpers");

function fixture(t) {
  const c = sandbox(t);
  const w = openJournal({ ...c, consumer: "isolated-test" });
  const h = c.handles;
  const orderId = "ord_demo_001";
  c.directory.customers.set(orderId, user);
  const order = { orderId, paymentStatus: "paid", fulfillmentStatus: "paid", channel: "hot_food",
    deliveryTaskId: null, deliveryStatus: null, merchantOrders: [
      { merchantId: "mer_hot_a", merchantOrderId: "mo_demo_001", kitchenStatus: "pending" },
      { merchantId: "mer_hot_b", merchantOrderId: "mo_demo_002", kitchenStatus: "pending" }
    ], items: [
      { name: "炸鸡", merchantId: "mer_hot_a", quantity: 1, remark: "PRIVATE" },
      { name: "披萨", merchantId: "mer_hot_b", quantity: 1, remark: "PRIVATE" }
    ] };
  const emit = raw => w.ingest(raw, async () => structuredClone(order), true);
  const box = k => w.inbox(h[k]);
  const trace = () => w.trace(h.admin);
  const event = (eventType, aggregateType, aggregateId, aggregateVersion, data = {}) => ({
    eventType, aggregateId, aggregateVersion, aggregateType, eventId: "evt_" + randomUUID(),
    requestId: "req_test", schemaVersion: 1, occurredAt: new Date().toISOString(),
    dedupeKey: [eventType, aggregateId, aggregateVersion, data.merchantOrderId].join(":"),
    data: { orderId: order.orderId, ...data }
  });
  const store = (n, action, v) => {
    const { merchantId, merchantOrderId, kitchenStatus } = order.merchantOrders[n];
    return { ...event("merchant." + action, "merchant_order", merchantOrderId, v,
      { merchantId, merchantOrderId, kitchenStatus }), merchantId };
  };
  const taskId = "tsk_demo_001";
  const delivery = (action, v, data = {}) => event("delivery." + action, "delivery_task", taskId, v, { taskId, ...data });
  const open = () => {
    order.deliveryTaskId = taskId;
    order.deliveryStatus = "unassigned";
    order.merchantOrders.forEach(s => { s.kitchenStatus = "accepted"; });
    return delivery("task_opened", 1, { campusId: "campus_demo", channel: order.channel, merchantCount: 2 });
  };
  return { ...c, w, emit, box, trace, order, event, store, delivery, open, taskId };
}

test("B 组虚构炸鸡和披萨商品，隔店分发且不信任事件中的额外资料", async t => {
  const { emit, box, store, trace, file } = fixture(t);
  const a = store(0, "order_created", 1);
  Object.assign(a.data, { items: [{ name: "披萨" }], pickupCode: "PRIVATE", address: "PRIVATE", role: "admin",
    recipientRef: "merchant:staff_b", phone: "PRIVATE" });
  await emit(a);
  await emit(store(1, "order_created", 1));
  assert.deepEqual(box("a").map(m => m.summary), ["订单号 ord_demo_001 · 本店订单 · 炸鸡 ×1"]);
  assert.deepEqual(box("b").map(m => m.summary), ["订单号 ord_demo_001 · 本店订单 · 披萨 ×1"]);
  assert.deepEqual(box("store"), []);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /PRIVATE/);
  evidence("shop-fixture", trace().messages);
});

test("同事件和换编号的重复付款、接单均幂等，打印请求单独留痕", async t => {
  const { emit, trace, order, box } = fixture(t);
  const pay = sample("payment.succeeded");
  const accept = sample("merchant.accepted");
  for (const event of [pay, accept]) {
    if (event === accept) order.merchantOrders[0].kitchenStatus = "accepted";
    assert.equal(await emit(event), "processed");
    assert.equal(await emit(event), "duplicate");
    assert.equal(await emit({ ...event, eventId: "evt_" + randomUUID() }), "duplicate");
  }
  await emit(sample("print.requested"));
  assert.deepEqual(trace().events.map(x => x.replays), [2, 2, 0]);
  assert.deepEqual(box("owner").map(x => x.summary), ["付款成功", "门店已接单"]);
  assert.equal(trace().messages.filter(x => x.eventType.startsWith("print.")).length, 0);
});

test("出餐后迟到的接单不倒退，任务已领后旧开放事件不重上架", async t => {
  const { w, handles: h, emit, trace, order, store, open, box } = fixture(t);
  const opened = open();
  await emit(opened);
  order.deliveryStatus = "assigned";
  await emit(sample("delivery.claimed"));
  order.merchantOrders[0].kitchenStatus = "ready";
  await emit(store(0, "ready", 3));
  assert.equal(await emit(sample("merchant.accepted")), "stale");
  assert.equal(await emit({ ...opened, eventId: "evt_old_open" }), "duplicate");
  assert.equal(trace().orders[0].stores[0].status, "ready");
  assert.equal(box("owner").filter(x => x.summary === "门店已接单").length, 0);
  assert.equal(box("r1").filter(x => x.purpose === "ready").length, 1);
  assert.deepEqual(w.available(h.r2), []);
});

test("同版本的 PG 逐店取消不相互吞掉，迟到付款保留付款事实但不重新开放", async t => {
  const { order, event, emit, box, trace } = fixture(t);
  order.merchantOrders.forEach(s => { s.kitchenStatus = "cancelled"; });
  order.fulfillmentStatus = "cancelled";
  for (const s of order.merchantOrders) {
    const raw = event("order.cancelled", "order", order.orderId, 4, s);
    const pg = { ...raw, parentOrderId: order.orderId, subOrderId: s.merchantOrderId,
      merchantId: s.merchantId, status: "cancelled", businessType: "hot_food" };
    assert.equal(await emit(pg), "processed");
    assert.equal(await emit(pg), "duplicate");
  }
  assert.deepEqual(box("a").map(x => x.merchantOrderId), ["mo_demo_001"]);
  assert.deepEqual(box("b").map(x => x.merchantOrderId), ["mo_demo_002"]);
  await emit(sample("payment.succeeded"));
  assert.equal(box("owner").filter(x => x.summary === "付款成功").length, 1);
  assert.equal(trace().orders[0].cancelled, true);
  assert.equal(trace().orders[0].offered, false);
});

test("按子单观察制作中，不把整单 preparing 推定为另一家已开始制作", async t => {
  const { emit, order, trace, store } = fixture(t);
  order.fulfillmentStatus = "preparing";
  order.merchantOrders[0].kitchenStatus = "preparing";
  await emit(store(0, "accepted", 2));
  await emit(store(1, "order_created", 1));
  assert.deepEqual(trace().messages.filter(m => m.purpose === "preparing").map(m => m.merchantOrderId), ["mo_demo_001"]);
});

test("任务异常和取消只发相关跑腿，明细异常依门店隔离，无进度误推", async t => {
  const { order, emit, event, open, box, taskId, delivery } = fixture(t);
  await emit(open());
  order.deliveryStatus = "assigned";
  await emit(sample("delivery.claimed"));
  await emit(event("delivery.task_updated", "delivery_item", "dli_demo", 2, {
    taskId, merchantOrderId: "mo_demo_001", stage: "pickup", status: "missing"
  }));
  assert.equal(box("a").filter(m => m.purpose === "exception").length, 1);
  assert.equal(box("b").filter(m => m.purpose === "exception").length, 0);
  assert.equal(box("admin").length, 1);
  assert.equal(box("customer").some(m => m.summary.includes("missing")), false);
  order.deliveryStatus = "cancelled";
  await emit(delivery("task_updated", 3, { status: "cancelled" }));
  assert.equal(box("r1").filter(m => m.purpose === "change").length, 2);
  assert.equal(box("r2").length, 0);
});

test("无行程分配、补绑和两次出餐快照合并，提醒按任务与子单各一次", async t => {
  const { order, emit, open, store, box, delivery } = fixture(t);
  await emit(open());
  order.deliveryStatus = "assigned";
  order.merchantOrders.forEach(s => { s.kitchenStatus = "ready"; });
  await emit(delivery("task_updated", 2, { status: "assigned", runnerId: "run_demo_001" }));
  assert.equal(box("a").some(m => m.purpose === "claimed"), false);
  await emit({ ...sample("delivery.claimed"), aggregateVersion: 3 });
  await emit(store(0, "ready", 3));
  await emit(store(1, "ready", 3));
  assert.equal(box("r1").filter(m => m.purpose === "ready").length, 2);
  assert.equal(box("a").filter(m => m.purpose === "claimed").length, 1);
  assert.equal(box("r2").length, 0);
});

test("异常、接单暂停、超时和权限内模式变化，管理员只主动收异常", async t => {
  const { emit, event, box, store, delivery, open, order } = fixture(t);
  const mode = event("merchant.accept_mode_changed", "merchant", "mer_hot_a", 1, { merchantId: "mer_hot_a" });
  delete mode.data.orderId;
  await emit(mode);
  assert.equal(box("admin").length, 0);
  assert.equal(box("a").length, 1);
  await emit(store(0, "accept_paused", 1));
  await emit(store(0, "timeout", 1));
  await emit(event("print.failed", "merchant_order", "mo_demo_001", 2, { merchantId: "mer_hot_a" }));
  await emit(event("notification.failed", "notification_job", "ntf_test", 1));
  await emit(event("payment.exception", "payment", "pay_fault", 1));
  const refund = event("refund.exception", "refund", "rf_one", 1, { refundId: "rf_one", code: "failed" });
  await emit(refund);
  await emit({ ...refund, eventId: "evt_repeated_refund" });
  await emit(event("admin.exception_updated", "order", order.orderId, 1));
  assert.equal(box("admin").length, 7);
  assert.equal(box("b").length, 0);
  await emit(open());
  await emit(delivery("timeout", 2));
  assert.equal(box("admin").length, 8);
  assert.equal(box("customer").length, 0);
});

test("伪造归属、冲突引用、未知事件及假支付拒收，游标和在库消息保持不变", async t => {
  const { emit, store, trace, w } = fixture(t);
  const raw = store(0, "order_created", 1);
  await assert.rejects(emit({ ...raw, merchantId: "mer_hot_b" }), /REFERENCE_CONFLICT/);
  await assert.rejects(emit({ ...raw, parentOrderId: "other" }), /REFERENCE_CONFLICT/);
  await assert.rejects(emit({ ...raw, merchantId: "mer_hot_b", data: { ...raw.data, merchantId: "mer_hot_b" } }), /STORE_MISMATCH/);
  await assert.rejects(emit({ ...raw, eventType: "order.unverified" }), /BAD_EVENT/);
  await assert.rejects(emit({ ...raw, data: { ...raw.data, channel: "convenience" } }), /CHANNEL_MISMATCH/);
  await assert.rejects(emit({ ...raw, eventType: "payment.succeeded" }), /INVALID_MOCK_PAYMENT/);
  assert.equal(w.cursor(), null);
  assert.deepEqual(trace().messages, []);
});

test("错误订阅人不收推送，订单送达重放只写一次进度", async t => {
  const { directory, order, emit, delivery, open, box } = fixture(t);
  await emit(open());
  directory.grants.set(order.orderId, { grantId: "grant_zero", userId: "usr_other", authorized: true });
  order.deliveryStatus = "delivered";
  await emit(delivery("completed", 4));
  await emit(delivery("completed", 5));
  assert.equal(box("customer").filter(m => m.summary === "订单已送达").length, 1);
  assert.equal(box("customer").filter(m => m.channel === "mock_subscription").length, 0);
  assert.deepEqual(box("other"), []);
});

test("一次授权不能用于第二个订单，不能只靠配送明细声称整单完成", async t => {
  const { directory, order, emit, delivery, open, box, event, taskId } = fixture(t);
  await emit(open());
  const grant = { grantId: "grant_once", userId: user, authorized: true };
  directory.grants.set(order.orderId, grant);
  await emit(event("delivery.item_delivered", "delivery_item", "item_demo", 1, { taskId }));
  assert.equal(box("customer").length, 0);
  order.deliveryStatus = "delivered";
  await emit(delivery("completed", 4));
  order.orderId = "ord_other";
  order.deliveryTaskId = "tsk_other";
  order.merchantOrders = [{ merchantId: "mer_hot_a", merchantOrderId: "mo_other", kitchenStatus: "ready" }];
  directory.customers.set(order.orderId, user);
  directory.grants.set(order.orderId, grant);
  await emit(event("delivery.completed", "delivery_task", "tsk_other", 4, { taskId: "tsk_other" }));
  assert.equal(box("customer").filter(m => m.channel === "mock_subscription").length, 1);
});
