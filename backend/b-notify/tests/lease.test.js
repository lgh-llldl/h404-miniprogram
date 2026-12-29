"use strict";

// Run against A's 4f97d0e server entry point with a fake persistence object.
// This exercises the actual HTTP routes, NOT PostgreSQL locks, SQL or clocks.
const { test: nodeTest } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { sandbox, sample, start, root, evidence } = require("./helpers");
const { createConsumer } = require("..");
const spec = fs.readFileSync(path.join(root, "docs/contracts/openapi.yaml"), "utf8");
const test = spec.includes("/api/v1/events/outbox/claim:") ? nodeTest :
  name => nodeTest.skip(name + " [需指定含 A09 的 B021_BASE]");

async function leaseFixture(t, options = {}) {
  const ctx = sandbox(t);
  const calls = [];
  const queue = [];
  const leases = new Map();
  const token = randomUUID();
  const principal = { role: "admin", actorId: "adm_lease", active: true, permissionScope: "all" };
  const view = {
    orderId: "ord_split_09", channel: "hot_food", paymentStatus: "paid", deliveryTaskId: null,
    merchantOrders: ["a", "b"].map(k => ({ merchantOrderId: "mo_split_" + k, merchantId: "mer_hot_" + k, kitchenStatus: "pending" })),
    items: [{ name: "测试炸鸡", merchantId: "mer_hot_a", quantity: 1 }, { name: "测试披萨", merchantId: "mer_hot_b", quantity: 1 }]
  };
  function offer(event, attempts = 1) {
    const record = { event, attempts, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 30000).toISOString() };
    queue.push(record);
    leases.set(event.eventId, record);
    return record;
  }
  const persistence = {
    async authenticate(s) { return s === token ? principal : null; },
    async authRoute(method, route, body, auth) {
      if (method === "GET" && route === "/auth/me") return auth;
      if (method === "GET" && route === "/deliveries/tsk_demo_001") {
        calls.push("task_read");
        return { taskId: view.deliveryTaskId, orderId: view.orderId, channel: view.channel,
          campusId: "campus_demo", address: { bedLabel: "NEVER_CACHE" } };
      }
    },
    async getOrder(id) {
      assert.equal(id, view.orderId);
      return view;
    },
    async consumeOutbox(auth, action, body, bearer) {
      assert.equal(bearer, token);
      assert.equal(auth.actorId, principal.actorId);
      calls.push(action);
      if (action === "claim") {
        assert.deepEqual(body, { pageSize: 2 });
        return { items: queue.splice(0, body.pageSize) };
      }
      const lease = leases.get(body.eventId);
      assert.deepEqual(body, { eventId: lease.event.eventId, leaseToken: lease.leaseToken });
      const saved = JSON.parse(fs.readFileSync(ctx.file));
      if (action === "ack") assert.ok(saved.events.some(e => e.eventId === body.eventId || e.replays));
      if (options.onReceipt) return options.onReceipt(action, lease);
      const state = action === "ack" ? "acked" : lease.attempts === 5 ? "dead" : "retry";
      return { state, attempts: lease.attempts, nextAttemptAt: state === "retry" ? new Date().toISOString() : null };
    }
  };
  const server = await start(0, { persistence });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const config = { origin: "http://127.0.0.1:" + server.address().port, actorId: "adm_lease", token,
    mode: "lease", pageSize: 2, file: ctx.file, directory: ctx.directory, simulateFailure: options.simulateFailure };
  const worker = () => createConsumer(config);
  return { ...ctx, worker, principal, config, calls, view, offer, token };
}

test("A09 模拟租约：两份正式分店样例通过 A 组 HTTP 路由，持久化后 ack", async t => {
  for (const op of ["claim", "ack", "nack"]) assert.ok(spec.includes("/api/v1/events/outbox/" + op + ":"));
  const { worker, handles, offer, calls, token, file } = await leaseFixture(t);
  const a = offer(sample("merchant.split.a"));
  offer(sample("merchant.split.b"));
  const w = worker();
  const accepted = await w.sync();
  assert.deepEqual(accepted, { acked: 2, retry: 0, dead: 0, conflict: 0 });
  assert.deepEqual(calls, ["claim", "ack", "ack"]);
  assert.match(w.inbox(handles.a)[0].summary, /测试炸鸡/);
  assert.match(w.inbox(handles.b)[0].summary, /测试披萨/);
  const saved = fs.readFileSync(file, "utf8");
  for (const secret of [token, a.leaseToken, a.event.data.pickupCode, "leaseToken"]) assert.equal(saved.includes(secret), false);
  const audit = w.trace(handles.admin, "ord_split_09");
  assert.equal(audit.messages.length, 2);
  evidence("lease-stub", { simulatedPersistence: true, calls, accepted, messages: audit.messages });
});

test("A09 模拟租约：单条失败 nack，来源重投后只补失败门店", async t => {
  let drop = true;
  const { worker, handles, offer, calls } = await leaseFixture(t, {
    simulateFailure: message => drop && message.recipientRef === "merchant:staff_a"
  });
  const raw = sample("merchant.split.a");
  offer(raw);
  offer(sample("merchant.split.b"));
  assert.deepEqual(await worker().sync(), { acked: 1, retry: 1, dead: 0, conflict: 0 });
  drop = false;
  offer(raw, 2);
  const next = worker();
  assert.equal((await next.sync()).acked, 1);
  assert.deepEqual(calls, ["claim", "nack", "ack", "claim", "ack"]);
  assert.equal(next.inbox(handles.a).length, 1);
  assert.equal(next.inbox(handles.b).length, 1);
  assert.equal(next.trace(handles.admin).attempts.filter(a => a.status === "failed_retryable").length, 1);
});

test("A09 模拟租约：ack 返回 409 后换租约重领，重启不二发", async t => {
  let expire = true;
  const { worker, handles, offer, calls } = await leaseFixture(t, {
    onReceipt: () => expire ? null : { state: "acked", attempts: 2, nextAttemptAt: null }
  });
  const raw = sample("merchant.split.a");
  const first = offer(raw);
  assert.equal((await worker().sync()).conflict, 1);
  expire = false;
  assert.notEqual(offer(raw, 2).leaseToken, first.leaseToken);
  const next = worker();
  assert.equal((await next.sync()).acked, 1);
  assert.deepEqual(calls, ["claim", "ack", "claim", "ack"]);
  const audit = next.trace(handles.admin);
  assert.equal(audit.attempts.length, 1);
  assert.equal(audit.issues[0].code, "LEASE_CONFLICT");
});

test("A09 模拟租约：回执异常不盲目 nack，重投保留一笔发送", async t => {
  let lost = true;
  const { worker, handles, offer, calls } = await leaseFixture(t, {
    onReceipt() {
      if (lost) throw Object.assign(new Error("simulated"), { status: 503, code: "TEST_DOWN" });
      return { state: "acked", attempts: 2, nextAttemptAt: null };
    }
  });
  const raw = sample("merchant.split.a");
  offer(raw);
  await assert.rejects(worker().sync(), /H404_HTTP_503/);
  lost = false;
  offer(raw, 2);
  const w = worker();
  await w.sync();
  assert.deepEqual(calls, ["claim", "ack", "claim", "ack"]);
  assert.equal(w.trace(handles.admin).attempts.length, 1);
  assert.equal(w.trace(handles.admin).issues[0].code, "RECEIPT_UNKNOWN");
});

test("A09 模拟租约：子单引用冲突，第五次 nack 进入来源 dead，保留异常", async t => {
  const { worker, handles, offer, calls } = await leaseFixture(t);
  offer({ ...sample("merchant.split.a"), subOrderId: "mo_split_b" }, 5);
  const w = worker();
  assert.equal((await w.sync()).dead, 1);
  assert.deepEqual(calls, ["claim", "nack"]);
  const audit = w.trace(handles.admin);
  assert.equal(audit.messages.length, 0);
  assert.deepEqual(audit.issues.map(x => x.code), ["READ_OR_DISPATCH_FAILED", "SOURCE_DEAD"]);
});

test("A09 模拟租约：无效、失效、错误角色及非全量授权主体不能发起 claim", async t => {
  const { worker, config, principal, calls } = await leaseFixture(t);
  await assert.rejects(createConsumer({ ...config, token: "not_a_session" }).sync(), /H404_HTTP_401/);
  for (const field of [{ role: "runner" }, { active: false }, { permissionScope: "own" }, { actorId: "other" }]) {
    const original = { ...principal };
    Object.assign(principal, field);
    await assert.rejects(worker().sync(), /FORBIDDEN/);
    Object.assign(principal, original);
  }
  assert.deepEqual(calls, []);
});

test("A09 模拟租约：先收到领取，受保护的任务摘要补校区，旧开放事件不重挂", async t => {
  const { worker, view, offer, calls, handles, file } = await leaseFixture(t);
  view.orderId = "ord_demo_001";
  view.deliveryTaskId = "tsk_demo_001";
  view.deliveryStatus = "assigned";
  view.merchantOrders[0].kitchenStatus = "ready";
  view.merchantOrders[1].kitchenStatus = "accepted";
  const claim = { ...sample("delivery.claimed"), status: "assigned", businessType: "hot_food",
    parentOrderId: view.orderId, subOrderId: null };
  offer(claim);
  offer({ ...claim, eventId: "evt_older_opened", eventType: "delivery.task_opened", aggregateVersion: 1,
    status: "task_opened", dedupeKey: "task_opened_1", data: { orderId: view.orderId, taskId: view.deliveryTaskId,
      channel: "hot_food", campusId: "campus_demo", merchantCount: 2, quotedRewardFen: 150, tripOrderCount: 1 } });
  const w = worker();
  assert.equal((await w.sync()).acked, 2);
  assert.deepEqual(calls, ["claim", "task_read", "ack", "ack"]);
  assert.deepEqual(w.available(handles.r2), []);
  assert.equal(w.inbox(handles.r1).filter(m => m.purpose === "ready").length, 1);
  assert.equal(w.trace(handles.admin).events[1].result, "stale");
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /NEVER_CACHE/);
});
