"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { createConsumer } = require("..");
const { setup, tokens, single, user, evidence } = require("./helpers");

test("SSE 实时唤醒、断开期间接单、独立 Node 进程接续 GET 游标、重连补出餐", async t => {
  const { w, worker, api, paid, manual, handles: h, file, origin } = await setup(t, { pageSize: 1 });
  await manual("a");
  let paidOrder;
  const disconnect = new AbortController();
  const stop = AbortSignal.any([disconnect.signal, AbortSignal.timeout(7000)]);
  await w.watch(stop, async result => {
    if (!paidOrder) paidOrder = await paid(single);
    else if (result.count > 0) disconnect.abort();
  });
  assert.equal(disconnect.signal.aborted, true);
  assert.equal(w.trace(h.admin).events.length, 2);
  const sub = paidOrder.shops.mer_hot_a;
  await api("a", "/merchant/orders/" + sub + "/accept", {});
  // Separate process uses only the journal path and simulated server-side bindings.
  const script = [
    'const { createConsumer } = require("./index");',
    'const directory = {sessions: new Map([[{}, {id:"lead",role:"owner",active:true}],',
    '[{}, {id:"usr_customer_demo",role:"customer",active:true}],',
    '...[1,2].map(n=>[{}, {role:"runner", id:"run_demo_00"+n,active:true, onDuty:true, canDeliver:true,',
    'campusId:"campus_demo",channels:["hot_food"],load:0}])]),',
    'customers:new Map([[process.argv[3],"usr_customer_demo"]]),grants:new Map()};',
    'createConsumer({origin:process.argv[1], file:process.argv[2], directory, mode:"mock",',
    'token:"mock-admin-adm_demo",actorId:"adm_demo",pageSize:1}).sync().then(r=>console.log(JSON.stringify(r)));'
  ].join("\n");
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script, origin, file, paidOrder.orderId],
      { cwd: require("node:path").resolve(__dirname, ".."), windowsHide: true });
    let out = "", errors = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { errors += d; });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(out) : reject(new Error(errors)));
  });
  assert.deepEqual(JSON.parse(output), { count: 3, failed: 0 });
  const next = worker();
  const [{ taskId }] = next.available(h.r1);
  await api("r1", "/deliveries/" + taskId + "/claim", {});
  await api("a", "/merchant/orders/" + sub + "/ready", {});
  const done = new AbortController();
  await next.watch(AbortSignal.any([done.signal, AbortSignal.timeout(7000)]), () => done.abort());
  const audit = next.trace(h.admin);
  assert.equal(audit.events.length, 7);
  assert.equal(audit.messages.filter(m => m.purpose === "ready").length, 1);
  assert.equal(audit.messages.filter(m => m.recipientRef === "owner:lead" && m.eventType === "payment.succeeded").length, 1);
  assert.deepEqual(next.available(h.r2), []);
  assert.deepEqual(await next.sync(), { count: 0, failed: 0 });
  evidence("reconnect", { before: 2, freshProcess: JSON.parse(output), after: audit.events.length,
    readyCount: audit.messages.filter(m => m.purpose === "ready").length });
});

test("模拟发送失败不回滚付款，显式续读只重试失败对象，保留两次尝试", async t => {
  let broken = true;
  const { paid, api, w, worker, handles: h, trace, manual, file } = await setup(t, {
    simulateFailure: m => broken && m.recipientRef === "merchant:staff_a" && m.purpose === "new_order"
  });
  await manual("a", "b");
  const { orderId } = await paid();
  const result = await w.sync();
  assert.equal(result.failed, 1);
  const first = trace().messages.find(m => m.status === "failed_retryable");
  assert.equal(first.failureReason, "MOCK_SEND_FAILED");
  assert.ok(trace().messages.some(m => m.purpose === "send_failure" && m.recipientRef === "admin:ops"));
  assert.equal((await api("customer", "/orders/" + orderId)).paymentStatus, "paid");
  assert.equal(JSON.parse(fs.readFileSync(file)).cursor, trace().events[0].eventId);
  broken = false;
  const next = worker();
  assert.deepEqual(await next.sync(), { count: 2, failed: 0 });
  const audit = next.trace(h.admin);
  const job = audit.messages.find(m => m.jobId === first.jobId);
  assert.equal(job.status, "sent");
  assert.equal(job.dedupeKey, first.dedupeKey);
  assert.deepEqual(audit.attempts.filter(a => a.jobId === job.jobId).map(a => a.status), ["failed_retryable", "sent"]);
  assert.equal(audit.messages.filter(m => m.recipientRef === "owner:lead" && m.eventType === "payment.succeeded").length, 1);
  assert.equal(next.inbox(h.a).length, 1);
  evidence("failed-and-recovered", { first, job, attempts: audit.attempts.filter(a => a.jobId === job.jobId) });
});

test("失败后换绑，旧门店消息撤销，不向新门店补发", async t => {
  const { manual, paid, w, person, trace, box } = await setup(t, { simulateFailure: m => m.recipientRef === "merchant:staff_a" });
  await manual("a");
  await paid(single);
  assert.equal((await w.sync()).failed, 1);
  person("a").merchantId = "mer_hot_b";
  assert.equal((await w.sync()).failed, 0);
  assert.equal(trace().messages.find(x => x.purpose === "new_order").status, "cancelled");
  assert.equal(box("a").length, 0);
});

test("顾客被拒绝拉取全量记录，身份伪造、权限撤销、换绑、跨校区及满载均受限", async t => {
  const { w, api, paid, directory, settings, person, handles: h, box, trace } = await setup(t);
  const { orderId } = await paid(single);
  assert.equal(await api("customer", "/events/outbox", null, 403), "FORBIDDEN");
  assert.equal(await api("customer", "/events/stream", null, 403), "FORBIDDEN");
  for (const token of [tokens.customer, tokens.a, tokens.r1]) assert.throws(() => createConsumer({ ...settings, token }), /FORBIDDEN/);
  for (const origin of ["https://example.invalid", "http://127.0.0.1:7897", "http://127.0.0.1:80@outside.invalid"]) {
    assert.throws(() => createConsumer({ ...settings, origin }), /LOOPBACK_ONLY/);
  }
  directory.customers.delete(orderId);
  await w.sync();
  assert.equal(box("customer").length, 0);
  assert.throws(() => w.trace({ role: "admin", id: "ops" }), /FORBIDDEN/);
  for (const role of ["customer", "owner", "a", "r2"]) assert.throws(() => w.trace(h[role]), /FORBIDDEN/);
  assert.throws(() => w.available(h.customer), /FORBIDDEN/);
  assert.throws(() => w.inbox(h.inactive), /FORBIDDEN/);
  for (const runner of ["away", "off", "wrong", "blocked", "full", "mixed"]) {
    assert.deepEqual(w.available(h[runner]), []);
    assert.deepEqual(box(runner), []);
  }
  assert.equal(box("a").length, 1);
  person("a").merchantId = "mer_hot_b";
  assert.deepEqual(box("a"), []);
  person("r1").onDuty = false;
  assert.deepEqual(w.available(h.r1), []);
  assert.deepEqual(box("r1"), []);
  person("admin").active = false;
  assert.throws(trace, /FORBIDDEN/);
});

test("已领后退款审核不误报取消，批准后撤任务并通知原跑腿，未领者无权", async t => {
  const { w, handles: h, api, paid, box, trace } = await setup(t);
  const { orderId } = await paid(single);
  await w.sync();
  const [{ taskId }] = w.available(h.r1);
  await api("r1", "/deliveries/" + taskId + "/claim", {});
  await w.sync();
  const refund = await api("customer", "/orders/" + orderId + "/cancel", {});
  assert.equal(refund.status, "pending_review");
  await w.sync();
  assert.equal(trace().orders[0].cancelled, false);
  assert.ok(box("admin").some(m => m.summary.includes("pending_review")));
  await api("admin", "/admin/refunds/" + refund.refundId + "/approve", { reason: "隔离审核" });
  await w.sync();
  assert.equal(trace().orders[0].cancelled, true);
  assert.equal(box("r1").filter(m => m.summary === "订单取消").length, 1);
  assert.deepEqual(box("r2"), []);
  assert.deepEqual(w.available(h.r2), []);
});

test("合购只提醒一次付款和一次开通，仍只有一个商品配送任务", async t => {
  const { w, paid, trace, box, directory } = await setup(t);
  const { orderId } = await paid(single, { buyPass: true });
  directory.customers.set(orderId, user);
  await w.sync();
  assert.equal(trace().events.filter(x => x.eventType === "payment.succeeded").length, 1);
  assert.equal(trace().events.filter(x => x.eventType === "delivery.task_opened").length, 1);
  assert.equal(trace(orderId).events.filter(x => x.eventType === "membership.activated").length, 1);
  assert.deepEqual(box("admin").map(x => x.summary), ["付款成功", "会员已开通"]);
});

test("消费者按身份与来源隔离，空页不重复投递，并行触发拒绝重入", async t => {
  const { w, paid, settings, handles: h } = await setup(t);
  await paid(single);
  const first = w.sync();
  await assert.rejects(w.sync(), /SYNC_IN_PROGRESS/);
  await first;
  const audit = w.trace(h.admin);
  audit.messages.length = 0;
  assert.ok(w.trace(h.admin).messages.length > 0);
  assert.throws(() => createConsumer({ ...settings, mode: "lease", actorId: "other" }), /WRONG_CONSUMER/);
  assert.deepEqual(await w.sync(), { count: 0, failed: 0 });
});

test("旧 Mock 仅有子单编号，恢复游标时缺少关联缓存可安全回查", async t => {
  const { paid, api, w, file, worker, handles } = await setup(t);
  const { orderId, shops } = await paid(single);
  await w.sync();
  const restored = JSON.parse(fs.readFileSync(file, "utf8"));
  restored.orders = [];
  fs.writeFileSync(file, JSON.stringify(restored));
  await api("a", "/merchant/orders/" + shops.mer_hot_a + "/ready", {});
  const next = worker();
  assert.deepEqual(await next.sync(), { count: 1, failed: 0 });
  const audit = next.trace(handles.admin, orderId);
  assert.equal(audit.events.at(-1).eventType, "merchant.ready");
  assert.equal(audit.orders[0].stores[0].status, "ready");
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /address|pickupCode|deliveryCode/);
});
