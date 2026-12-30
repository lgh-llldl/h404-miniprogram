"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setup, user, single, cross, evidence } = require("./helpers");

const action = (sub, step) => "/merchant/orders/" + sub + "/" + step;
const filter = (list, purpose) => list.filter(m => m.purpose === purpose);

test("跨两店 13 步：拆单、单任务竞争、逐店取齐、一次送达订阅、全链路审计", async t => {
  const { api, manual, paid, w, handles: h, directory, box, trace, events, file } = await setup(t);
  await manual("a", "b");
  const { orderId, shops, quote, paymentId } = await paid();
  const a = shops.mer_hot_a, b = shops.mer_hot_b;
  assert.equal(quote.totalFen, 1700);
  assert.equal((await api("customer", "/mock/payments/" + paymentId + "/succeed", {})).duplicated, true);
  directory.grants.set(orderId, { userId: user, authorized: true, grantId: "grant_one" });
  assert.deepEqual(await w.sync(), { count: 3, failed: 0 });
  assert.equal(box("owner").length, 1);
  assert.equal(trace().messages.filter(m => m.eventType === "payment.succeeded" && m.recipientRef === "owner:lead").length, 1);
  assert.equal(box("a")[0].merchantOrderId, a);
  assert.equal(box("b")[0].merchantOrderId, b);
  assert.match(box("a")[0].summary, /跨店测试 A/);
  assert.match(box("b")[0].summary, /跨店测试 B/);
  assert.equal(box("store").length, 0);
  assert.equal(box("other").length, 0);
  for (const [who, sku] of [["a", cross[0]], ["b", cross[1]]]) {
    const row = await api(who, "/orders/" + orderId);
    assert.deepEqual(row.items.map(i => i.skuId), [sku]);
  }
  assert.equal(await api("b", action(a, "accept"), {}, 403), "FORBIDDEN");
  await api("a", action(a, "accept"), {}, 200, "b021-accept-a");
  await api("a", action(a, "accept"), {}, 200, "b021-accept-a");
  assert.equal(await api("a", action(a, "accept"), {}, 409), "ORDER_STATE_CONFLICT");
  await w.sync();
  assert.deepEqual(w.available(h.r1), []);
  await api("b", action(b, "accept"), {});
  await w.sync();
  const tasks = (await api("r1", "/deliveries/available")).items;
  assert.equal(tasks.length, 1);
  const [{ taskId, merchantCount }] = tasks;
  assert.equal(merchantCount, 2);
  for (const runner of ["r1", "r2"]) {
    assert.deepEqual(w.available(h[runner]), [{ taskId, channel: "hot_food", campusId: "campus_demo", merchantCount: 2 }]);
    assert.equal(filter(box(runner), "available").length, 1);
  }
  assert.deepEqual(trace(orderId).messages.filter(m => m.purpose === "available").map(m => m.recipientRef).sort(),
    ["runner:run_demo_001", "runner:run_demo_002"]);
  const claim = "/deliveries/" + taskId + "/claim";
  const race = await Promise.allSettled(["r1", "r2"].map(r => api(r, claim, {})));
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  const winner = race[0].status === "fulfilled" ? "r1" : "r2";
  const other = winner === "r1" ? "r2" : "r1";
  assert.match(race.find(r => r.status === "rejected").reason.message, /DELIVERY_ALREADY_CLAIMED/);
  assert.equal(await api(other, claim, {}, 409), "DELIVERY_ALREADY_CLAIMED");
  assert.equal(await api(other, "/orders/" + orderId, null, 403), "FORBIDDEN");
  await w.sync();
  assert.deepEqual(w.available(h[other]), []);
  assert.deepEqual(box(other), []);
  assert.deepEqual((await api(other, "/deliveries/available")).items, []);
  assert.equal(filter(box("a"), "claimed").length, 1);
  assert.equal(filter(box("b"), "claimed").length, 1);
  for (const [who, sub] of [["a", a], ["b", b]]) {
    await api(who, action(sub, "ready"), {});
    await w.sync();
    if (who === "a") assert.match(box("customer").at(-1).summary, /部分门店/);
  }
  assert.deepEqual(filter(box(winner), "ready").map(m => m.merchantOrderId), [a, b]);
  assert.equal(filter(box(other), "ready").length, 0);
  const rawVisibility = {
    merchantSawClaim: (await events("a")).some(x => x.eventType === "delivery.claimed"),
    runnerSawReady: (await events(winner)).some(x => x.eventType === "merchant.ready")
  };
  const taskView = await api(winner, "/orders/" + orderId);
  assert.equal(taskView.task.items.length, 2);
  const orderNo = taskView.orderNo || (await api("customer", "/orders/" + orderId)).orderNo;
  for (const [n, sub] of [a, b].entries()) {
    const pickup = await api(winner, "/deliveries/" + taskId + "/pickup", { merchantOrderId: sub, orderNo });
    assert.equal(pickup.status, n ? "picked_up" : "assigned");
    await w.sync();
  }
  // A06-2 verifies once per customer order, including all its store items.
  const endpoint = item => "/deliveries/" + taskId + "/items/" + item.itemId + "/complete";
  const [first, second] = taskView.task.items;
  assert.equal(await api(winner, endpoint(first), {}, 400), "DELIVERY_PROOF_REQUIRED");
  assert.equal(filter(box("customer"), "delivered").length, 0);
  const uploaded = await api(winner, "/uploads/delivery-proof", {
    taskId,
    contentType: "image/png",
    dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  });
  const proofPhotoUrl = uploaded.proofPhotoUrl;
  for (let n = 0; n < 2; n++) {
    const result = await api(winner, endpoint(first), { proofPhotoUrl }, 200, "complete_once");
    assert.equal(result.status, "delivered");
    await w.sync();
    assert.equal(filter(box("customer"), "delivered").length, 1);
  }
  assert.equal(await api(winner, endpoint(second), { proofPhotoUrl }, 409), "ORDER_STATE_CONFLICT");
  await w.sync();
  assert.equal(filter(box("customer"), "delivered").length, 1);
  assert.equal((await api("customer", "/orders/" + orderId)).deliveryStatus, "delivered");
  const audit = trace(orderId);
  assert.equal(audit.events.filter(e => e.eventType === "delivery.item_delivered").length, 2);
  const source = await events("admin");
  assert.deepEqual(audit.events.map(x => x.eventId), source.map(x => x.eventId));
  assert.equal(audit.events.filter(e => e.eventType === "delivery.task_opened").length, 1);
  assert.equal(audit.events.filter(e => e.eventType === "merchant.accepted").length, 2);
  assert.equal(audit.events.filter(e => e.eventType === "delivery.completed").length, 1);
  assert.equal(box("admin").length, 1);
  assert.equal(audit.attempts.length, audit.messages.length);
  assert.equal(new Set(audit.messages.map(m => m.dedupeKey)).size, audit.messages.length);
  assert.ok(audit.messages.every(m => m.orderId === orderId && m.status === "sent" && !m.failureReason &&
    Number.isFinite(Date.parse(m.processedAt)) && m.summary && m.eventType && m.recipientRef && m.channel &&
    Object.hasOwn(m, "merchantOrderId") && Object.hasOwn(m, "taskId")));
  assert.ok(!JSON.stringify(box("a")).includes(b) && !JSON.stringify(box("b")).includes(a));
  assert.doesNotMatch(JSON.stringify(box("a")), /跨店测试 B/);
  assert.doesNotMatch(JSON.stringify(box("b")), /跨店测试 A/);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /pickupCode|deliveryCode|leaseToken|contactPhone|roomNo|address|remark|Bearer/i);
  assert.equal((await w.sync()).count, 0);
  evidence("cross-store", { testedAt: new Date().toISOString(), winner, rawVisibility, ...audit });
});

test("单店自动接单、领取前出餐和重连后补齐出餐提醒，未授权只更新订单页", async t => {
  const { api, paid, w, worker, handles: h, box, trace } = await setup(t);
  const { orderId, shops } = await paid(single);
  await w.sync();
  const [{ taskId }] = w.available(h.r1);
  await api("a", action(shops.mer_hot_a, "ready"), {});
  await w.sync();
  assert.equal(filter(box("r1"), "ready").length, 0);
  await api("r1", "/deliveries/" + taskId + "/claim", {});
  const restart = worker();
  assert.equal((await restart.sync()).count, 1);
  assert.equal(filter(restart.inbox(h.r1), "ready").length, 1);
  assert.deepEqual(restart.available(h.r2), []);
  const { task, merchantOrders } = await api("r1", "/orders/" + orderId);
  const { merchantOrderId } = merchantOrders[0];
  const { orderNo } = await api("customer", "/orders/" + orderId);
  await api("r1", "/deliveries/" + taskId + "/pickup", { merchantOrderId, orderNo });
  const uploaded = await api("r1", "/uploads/delivery-proof", {
    taskId,
    contentType: "image/png",
    dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  });
  await api("r1", "/deliveries/" + taskId + "/items/" + task.items[0].itemId + "/complete", { proofPhotoUrl: uploaded.proofPhotoUrl });
  await restart.sync();
  assert.ok(restart.inbox(h.customer).every(x => x.channel === "mock_page"));
  assert.match(restart.inbox(h.customer).at(-1).summary, /订单已送达/);
  assert.equal(restart.trace(h.admin).messages.filter(x => x.channel === "mock_subscription").length, 0);
});

test("小卖部订单只进本店，保留冲泡数量，隐藏权益分配和顾客备注", async t => {
  const { paid, box, w, trace } = await setup(t);
  await paid(["shop-noodles::普通桶"], { channel: "convenience", noodleQty: 2,
    items: [{ skuId: "shop-noodles::普通桶", quantity: 3 }] });
  await w.sync();
  assert.match(box("store")[0].summary, /冲泡 2 份/);
  assert.doesNotMatch(JSON.stringify(box("store")), /noodleFreeQty|noodlePaidQty|会员|remark|电话/);
  assert.deepEqual(box("a"), []);
  assert.deepEqual(box("b"), []);
  assert.equal(trace().orders[0].channel, "convenience");
});

test("独立会员付款、开通各一次，无制作、无配送、无打印", async t => {
  const { api, trace, w, box, directory } = await setup(t);
  const { purchaseId } = await api("customer", "/membership/purchases", { channel: "convenience", agreed: true });
  directory.customers.set(purchaseId, user);
  const { paymentId } = await api("customer", "/membership/purchases/" + purchaseId + "/pay", { payChannel: "alipay_mock" });
  await api("customer", "/mock/payments/" + paymentId + "/succeed", {});
  await w.sync();
  assert.deepEqual(trace().events.map(e => e.eventType), ["payment.succeeded", "membership.activated", "entitlement.updated"]);
  assert.equal(box("owner").length, 2);
  assert.equal(box("admin").length, 2);
  assert.equal(trace().orders.length, 0);
  assert.ok(trace().messages.every(m => !m.orderId && !m.taskId && !m.merchantOrderId));
  for (const who of ["a", "b", "store", "r1", "r2", "other"]) assert.deepEqual(box(who), []);
});

test("接单前取消，父单事件覆盖两家本店停做并保留退款进度", async t => {
  const { manual, paid, api, w, box, trace } = await setup(t);
  await manual("a", "b");
  const { orderId, shops } = await paid();
  await w.sync();
  const refund = await api("customer", "/orders/" + orderId + "/cancel", {});
  await w.sync();
  assert.equal(refund.status, "refund_pending");
  assert.equal(filter(box("a"), "stop")[0].merchantOrderId, shops.mer_hot_a);
  assert.equal(filter(box("b"), "stop")[0].merchantOrderId, shops.mer_hot_b);
  assert.equal(trace().events.filter(e => e.eventType === "order.cancelled").length, 1);
  assert.ok(trace().orders[0].cancelled);
  assert.match(box("customer").at(-1).summary, /refund_pending/);
  assert.equal(box("admin").length, 1);
  await api("admin", "/admin/refunds/" + refund.refundId + "/approve", { reason: "模拟核对" });
  await w.sync();
  assert.match(box("owner").at(-1).summary, /succeeded/);
});

test("拒单关联原子单，异常只发本店、负责人及管理员，过滤自由文本", async t => {
  const { manual, paid, api, w, box, trace, file } = await setup(t);
  await manual("a", "b");
  const { shops } = await paid();
  await w.sync();
  await api("a", action(shops.mer_hot_a, "reject"), { reason: "PRIVATE_INPUT_SHOULD_NOT_APPEAR" });
  await w.sync();
  for (const who of ["admin", "owner", "a", "customer"]) assert.match(box(who).at(-1).summary, /拒单/);
  assert.equal(filter(box("b"), "exception").length, 0);
  assert.ok(!trace().orders[0].offered);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /PRIVATE_INPUT/);
});

test("内存 Mock 双自动接单缺取货点时，消费侧拦截并发异常，绝不补写业务单", async t => {
  const { paid, api, w, trace, box, handles: h } = await setup(t);
  const { orderId } = await paid();
  await w.sync();
  const tasks = (await api("r1", "/deliveries/available")).items;
  assert.equal(tasks.length, 1);
  const order = trace(orderId).orders[0];
  assert.equal(order.stores.length, 2);
  if (tasks[0].merchantCount !== 2) {
    assert.ok(order.blocked);
    assert.deepEqual(w.available(h.r1), []);
    assert.equal(filter(box("admin"), "incomplete_task").length, 1);
  } else assert.equal(w.available(h.r1)[0].merchantCount, 2);
  evidence("auto-check", { sourceMerchantCount: tasks[0].merchantCount, actualSubOrders: order.stores.length,
    blocked: order.blocked, alerts: filter(box("admin"), "incomplete_task").length });
});
