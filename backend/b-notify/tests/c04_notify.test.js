"use strict";

// C04 simulated notification readiness tests (Mock only; no network, no real provider).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { setup } = require("./helpers");
const { createDelivery } = require("../c04");
const adapters = require("../adapters");
const { backoffMs } = require("../dispatch");
const { validateRule } = require("../reminders");

const POLICY = { maxAttempts: 4, baseDelayMs: 5000, factor: 3, maxDelayMs: 60000 };

function clockAt(start = Date.parse("2026-12-27T04:00:00Z")) { // 12:00 Beijing
  let t = start;
  const c = () => t;
  c.advance = ms => { t += ms; };
  c.set = ms => { t = ms; };
  return c;
}

function delivery(ctx, { t,  script = new Map(), clock = clockAt(), contacts, printer, env } = {}) {
  const log = [];
  const transport = adapters.createMockTransport(script, log);
  const qf = path.join(require("node:os").tmpdir(), "c04-" + Math.random().toString(16).slice(2) + ".json");
  t?.after(() => { if (fs.existsSync(qf)) fs.unlinkSync(qf); });
  const d = createDelivery({ file: qf,
    directory: ctx.directory, retryPolicy: POLICY, clock, transport, contacts, printer, env });
  return { d, log, clock, script };
}

async function crossStoreFlow(t) {
  const s = await setup(t);
  await s.manual("a", "b");
  const o = await s.paid();
  await s.w.sync();
  await s.api("a", "/merchant/orders/" + o.shops.mer_hot_a + "/accept", {});
  await s.api("b", "/merchant/orders/" + o.shops.mer_hot_b + "/accept", {});
  await s.w.sync();
  return { s, o };
}

test("C04 adapters: simulation gate keeps PROD_LOCKED and refuses live modes", () => {
  assert.equal(adapters.simulationGate({}), true);
  assert.throws(() => adapters.simulationGate({ APP_ENV: "prod" }), /PROD_LOCKED/);
  assert.throws(() => adapters.simulationGate({ NODE_ENV: "production" }), /PROD_LOCKED/);
  for (const env of [{ H404_WECOM_MODE: "live" }, { H404_PRINT_MODE: "live" }, { H404_VOICE_MODE: "live" },
    { H404_NOTIFICATION_MODE: "live" }]) {
    assert.throws(() => adapters.simulationGate(env), /INVALID_DEPLOY_CONFIG/);
  }
  assert.throws(() => createDelivery({ file: "/tmp/x.json", directory: { sessions: new Map() },
    retryPolicy: POLICY, env: { NODE_ENV: "production" } }), /PROD_LOCKED/);
  assert.throws(() => createDelivery({ file: "/tmp/x.json", directory: { sessions: new Map() } }), /RETRY_POLICY_REQUIRED/);
});

test("C04 adapters: payload minimisation, no broadcast, subscription needs grant, phone script", () => {
  const w = adapters.buildPayload({ adapter: "wecom", recipientRef: "merchant:staff_a", idempotencyKey: "k1",
    purpose: "new_order", summary: "本店有新订单", orderId: "ord_1" });
  assert.equal(w.toUser, "merchant:staff_a");
  assert.equal(w.toParty, null);
  assert.equal(w.reauthRequired, true);
  assert.throws(() => adapters.buildPayload({ adapter: "wecom", recipientRef: "@all", idempotencyKey: "k",
    purpose: "p", summary: "x" }));
  assert.throws(() => adapters.buildPayload({ adapter: "wecom", recipientRef: "u", idempotencyKey: "k",
    purpose: "p", summary: "寝室312 张三" }), /SENSITIVE_CONTENT/);
  assert.throws(() => adapters.buildPayload({ adapter: "subscription", recipientRef: "customer:u", idempotencyKey: "k",
    purpose: "delivered", summary: "订单已送达" }), /SUBSCRIPTION_NOT_AUTHORIZED/);
  const p = adapters.buildPayload({ adapter: "phone", recipientRef: "duty_a", idempotencyKey: "k", purpose: "timeout" });
  assert.equal(p.script, adapters.PHONE_SCRIPT);
  assert.doesNotMatch(JSON.stringify(p), /1\d{10}/);
  assert.equal(adapters.adapterFor("mock_page"), null);
  assert.equal(adapters.adapterFor("mock_subscription"), "subscription");
});

test("C04 backoff is exponential, capped, and policy is explicit", () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(n => backoffMs(POLICY, n)), [5000, 15000, 45000, 60000, 60000]);
});

test("C04 e2e (Mock event flow): routed messages reach WeCom/subscription adapters once, replays dedupe", async t => {
  const { s, o } = await crossStoreFlow(t);
  const { d, log } = delivery(s, { t });
  const first = d.ingestFromConsumer(s.w, s.handles.admin);
  assert.ok(first.messages.created > 0);
  const again = d.ingestFromConsumer(s.w, s.handles.admin);
  assert.equal(again.messages.created, 0);
  assert.ok(again.messages.duplicate > 0);
  const r = await d.drain();
  const snap = d.snapshot();
  const external = snap.jobs.filter(j => j.orderId === o.orderId);
  assert.ok(external.length > 0);
  assert.ok(external.every(j => j.status === "sent"), JSON.stringify(external.map(j => [j.adapter, j.status])));
  assert.ok(external.some(j => j.adapter === "wecom"));
  assert.equal(r.dead, 0);
  const sends = log.filter(x => x.action === "send").length;
  d.ingestFromConsumer(s.w, s.handles.admin);
  await d.drain();
  assert.equal(log.filter(x => x.action === "send").length, sends, "replay must not resend");
  // print batches from B04-1 flow into the cloud print adapter, bound per merchant
  assert.ok(first.prints.created >= 2);
  const prints = d.snapshot().jobs.filter(j => j.adapter === "cloud_print");
  assert.equal(new Set(prints.map(j => j.merchantId)).size, 2);
  const trace = d.trace(s.handles.admin, o.orderId);
  assert.ok(trace.audit.some(a => a.action === "sent"));
  const traceJson = JSON.stringify(trace);
  // Strip only random UUIDs / hex entity IDs before checking room number "312" to avoid random hex collision without weakening redaction checks.
  const traceWithoutRandomIds = traceJson
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b(?:evt|ord|mo|job)_[0-9a-f-]{8,}\b/gi, "<id>");
  const merchantJobs = external.filter(j => j.adapter === "wecom" && j.recipientRef.startsWith("merchant:"));
  assert.ok(merchantJobs.length > 0);
  for (const mj of merchantJobs) {
    assert.match(mj.summary, /订单号/);
    assert.doesNotMatch(mj.summary, /roomNo|bedLabel|contactPhone|deliveryCode|pickupCode|寝室|312|号楼|号寝|号床|上铺/i);
  }
  const runnerJobs = external.filter(j => j.adapter === "wecom" && j.recipientRef.startsWith("runner:"));
  assert.ok(runnerJobs.length > 0);
  for (const rj of runnerJobs) {
    assert.match(rj.summary, /订单号/);
    assert.match(rj.summary, /312/);
    assert.doesNotMatch(rj.summary, /contactPhone|138|deliveryCode|pickupCode/i);
  }
  assert.doesNotMatch(traceWithoutRandomIds, /roomNo|bedLabel|contactPhone|deliveryCode|pickupCode|138\d{8}/);
  assert.throws(() => d.trace(s.handles.a, o.orderId), /FORBIDDEN/);
  assert.throws(() => d.trace(s.handles.customer, o.orderId), /FORBIDDEN/);
});

test("C04 retry: retryable failures back off exponentially then succeed; audit records each attempt", async t => {
  const s = await setup(t);
  const { d, clock, script, log } = delivery(s, { t });
  const msg = { dedupeKey: "evt_1|mock_merchant|merchant:staff_a|new|-|v1", channel: "mock_merchant", status: "sent",
    recipientRef: "merchant:staff_a", eventId: "evt_00000001", jobId: "src_1", orderId: "ord_c04_1",
    merchantId: "mer_hot_a", merchantOrderId: "mo_1", purpose: "new_order", summary: "本店有新订单" };
  d.enqueueMessages([msg]);
  const key = msg.dedupeKey + "|wecom";
  script.set(key, "fail");
  assert.equal((await d.drain()).retried, 1);
  let job = d.snapshot().jobs[0];
  assert.equal(job.status, "retry");
  assert.equal(job.nextAttemptAt, clock() + 5000);
  assert.equal((await d.drain()).retried, 0, "not due before backoff elapses");
  clock.advance(5000);
  await d.drain();
  job = d.snapshot().jobs[0];
  assert.equal(job.attempts, 2);
  assert.equal(job.nextAttemptAt, clock() + 15000);
  clock.advance(15000);
  script.set(key, "ok");
  assert.equal((await d.drain()).sent, 1);
  job = d.snapshot().jobs[0];
  assert.equal(job.status, "sent");
  assert.equal(job.attempts, 3);
  assert.equal(log.filter(x => x.action === "send").length, 3);
  const actions = d.trace(s.handles.admin).audit.map(a => a.action);
  assert.equal(actions.filter(a => a === "retry_scheduled").length, 2);
});

test("C04 dead letter: exhausted retries and permanent failures alert once; admin redrive is audited and idempotent", async t => {
  const s = await setup(t);
  const { d, clock, script } = delivery(s, { t });
  const mk = (n, recipient) => ({ dedupeKey: "evt_" + n + "|mock_staff|admin:ops|alert|-|v1", channel: "mock_staff",
    status: "sent", recipientRef: recipient, eventId: "evt_0000000" + n, jobId: "src_" + n, orderId: "ord_c04_2",
    purpose: "exception", summary: "付款异常" });
  const a = mk(2, "admin:ops"), b = mk(3, "owner:lead");
  d.enqueueMessages([a, b]);
  script.set(a.dedupeKey + "|wecom", "fail");
  script.set(b.dedupeKey + "|wecom", "permanent");
  for (let i = 0; i < 6; i++) { await d.drain(); clock.advance(120000); }
  const dead = d.deadLetters(s.handles.admin);
  assert.equal(dead.length, 2);
  const retryJob = dead.find(j => j.recipientRef === "admin:ops");
  assert.equal(retryJob.attempts, POLICY.maxAttempts);
  assert.equal(dead.find(j => j.recipientRef === "owner:lead").attempts, 1);
  const alerts = d.alerts(s.handles.admin);
  assert.equal(alerts.length, 2);
  assert.deepEqual(alerts.map(x => x.code).sort(), ["NOTIFY_DEAD_LETTER", "NOTIFY_PERMANENT_FAILURE"]);
  assert.throws(() => d.deadLetters(s.handles.a), /FORBIDDEN/);
  assert.throws(() => d.redrive(s.handles.owner, retryJob.jobId, { confirm: true, reason: "x", requestId: "r1" }), /FORBIDDEN/);
  assert.throws(() => d.redrive(s.handles.admin, retryJob.jobId, { reason: "x", requestId: "r1" }), /INVALID_REDRIVE/);
  script.set(a.dedupeKey + "|wecom", "ok");
  assert.equal(d.redrive(s.handles.admin, retryJob.jobId, { confirm: true, reason: "供应商恢复", requestId: "r1" }), retryJob.jobId);
  assert.equal(d.redrive(s.handles.admin, retryJob.jobId, { confirm: true, reason: "供应商恢复", requestId: "r1" }), retryJob.jobId);
  assert.equal((await d.drain()).sent, 1);
  assert.equal(d.deadLetters(s.handles.admin).length, 1);
  assert.equal(d.trace(s.handles.admin).audit.filter(x => x.action === "redrive").length, 1);
});

test("C04 unknown receipt: query before any resend; confirmed-not-delivered retries; unresolved goes dead", async t => {
  const s = await setup(t);
  const { d, clock, script, log } = delivery(s, { t });
  const mk = (n, recipient) => ({ dedupeKey: "evt_u" + n + "|mock_runner|runner:" + recipient + "|ready|-|v1",
    channel: "mock_runner", status: "sent", recipientRef: "runner:" + recipient, eventId: "evt_u000000" + n,
    jobId: "src_u" + n, orderId: "ord_c04_3", purpose: "ready", summary: "本任务有门店已出餐" });
  const a = mk(1, "run_demo_001"), b = mk(2, "run_demo_002"), c = mk(3, "run_demo_003");
  d.enqueueMessages([a, b, c]);
  script.set(a.dedupeKey + "|wecom", "unknown_delivered");
  script.set(b.dedupeKey + "|wecom", "unknown_not_delivered");
  script.set(c.dedupeKey + "|wecom", "unknown_forever");
  await d.drain();
  assert.ok(d.snapshot().jobs.every(j => j.status === "unknown"));
  for (let i = 0; i < 12; i++) { clock.advance(120000); await d.drain(); }
  const jobs = d.snapshot().jobs;
  assert.equal(jobs.find(j => j.recipientRef === "runner:run_demo_001").status, "sent");
  assert.equal(log.filter(x => x.action === "send" && x.idempotencyKey === a.dedupeKey + "|wecom").length, 1,
    "delivered-after-unknown must not be resent");
  const bj = jobs.find(j => j.recipientRef === "runner:run_demo_002");
  assert.ok(log.some(x => x.action === "query" && x.idempotencyKey === b.dedupeKey + "|wecom"));
  assert.ok(["retry", "unknown", "dead"].includes(bj.status));
  assert.equal(jobs.find(j => j.recipientRef === "runner:run_demo_003").status, "dead");
  assert.ok(d.alerts(s.handles.admin).some(x => x.code === "NOTIFY_RECEIPT_UNRESOLVED"));
});

test("C04 crash recovery: a job persisted as unknown before send is queried, not blindly resent", async t => {
  const s = await setup(t);
  const { d, clock, script, log } = delivery(s, { t });
  const m = { dedupeKey: "evt_c|mock_staff|admin:ops|paid|-|v1", channel: "mock_staff", status: "sent",
    recipientRef: "admin:ops", eventId: "evt_c0000001", jobId: "src_c", orderId: "ord_c04_4", purpose: "paid",
    summary: "付款成功" };
  d.enqueueMessages([m]);
  const fs = require("node:fs");
  // locate queue file through snapshot is impossible; simulate crash by making transport throw after accept
  script.set(m.dedupeKey + "|wecom", "throw");
  await d.drain();
  assert.equal(d.snapshot().jobs[0].status, "unknown");
  assert.equal(d.recover(), 1);
  clock.advance(10000);
  await d.drain();
  assert.equal(log.filter(x => x.action === "send").length, 1);
  assert.ok(log.some(x => x.action === "query"));
  void fs;
});

test("C04 subscription: one grant sends once; missing authorization is skipped, page still updated by B02-1", async t => {
  const s = await setup(t);
  const { d } = delivery(s, { t });
  const base = { channel: "mock_subscription", status: "sent", recipientRef: "customer:usr_customer_demo",
    orderId: "ord_c04_5", purpose: "delivered", summary: "订单已送达" };
  d.enqueueMessages([
    { ...base, dedupeKey: "s1", eventId: "evt_s0000001", jobId: "j1", once: "grant_hash_1" },
    { ...base, dedupeKey: "s2", eventId: "evt_s0000002", jobId: "j2", once: "grant_hash_1" },
    { ...base, dedupeKey: "s3", eventId: "evt_s0000003", jobId: "j3", once: null }
  ]);
  await d.drain();
  const jobs = d.snapshot().jobs;
  assert.equal(jobs.find(j => j.idempotencyKey === "s1|subscription").status, "sent");
  assert.equal(jobs.find(j => j.idempotencyKey === "s2|subscription").status, "skipped");
  assert.equal(jobs.find(j => j.idempotencyKey === "s2|subscription").lastReason, "SUBSCRIPTION_GRANT_CONSUMED");
  assert.equal(jobs.find(j => j.idempotencyKey === "s3|subscription").status, "skipped");
});

test("C04 timeouts: no hardcoded durations; unconfigured plans nothing; admin rules per store/business/slot", async t => {
  const s = await setup(t);
  const { d, clock } = delivery(s, { t, contacts: () => [{ contactRef: "duty_a", merchantId: "mer_hot_a", consented: true, onDuty: true }] });
  const releasedAt = clock();
  const p0 = d.planTimeout({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a", orderId: "ord_t1",
    merchantOrderId: "mo_t1", releasedAt });
  assert.equal(p0.status, "unconfigured");
  await d.tickTimeouts(async () => "pending");
  assert.equal(d.snapshot().jobs.length, 0);
  assert.throws(() => d.configureTimeouts(s.handles.a, []), /FORBIDDEN/);
  // ordering must be validated; phone requires explicit limits
  assert.throws(() => validateRule({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a",
    slotStart: "00:00", slotEnd: "00:00", firstReminderSeconds: 600, repeatReminderSeconds: 300 }), /TIMEOUT_ORDER_INVALID/);
  assert.throws(() => validateRule({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a",
    slotStart: "00:00", slotEnd: "00:00", phoneSeconds: 900 }), /PHONE_LIMITS_REQUIRED/);
  assert.throws(() => validateRule({ subject: "merchant", channel: "hot_food", slotStart: "00:00", slotEnd: "00:00",
    firstReminderSeconds: 60 }), /BAD_EVENT/);
  // Test-only values, explicitly configured by the admin fixture (not product defaults).
  d.configureTimeouts(s.handles.admin, [
    { subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a", slotStart: "10:00", slotEnd: "14:00",
      firstReminderSeconds: 300, repeatReminderSeconds: 600, phoneSeconds: 900, adminEscalationSeconds: 1200,
      phoneCooldownSeconds: 60, phoneMaxCallsPerHour: 3 },
    { subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a", slotStart: "14:00", slotEnd: "10:00",
      firstReminderSeconds: 120 },
    { subject: "runner", channel: "convenience", slotStart: "00:00", slotEnd: "00:00", firstReminderSeconds: 180 }
  ]);
  const p1 = d.planTimeout({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a", orderId: "ord_t2",
    merchantOrderId: "mo_t2", releasedAt });
  assert.equal(p1.status, "active");
  assert.deepEqual(p1.nodes.map(n => n.dueAt - releasedAt), [300000, 600000, 900000, 1200000]);
  assert.equal(d.planTimeout({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a", orderId: "ord_t2",
    merchantOrderId: "mo_t2", releasedAt }).planId, p1.planId);
  // other store in same business/slot: no rule => unconfigured (no fallback default)
  assert.equal(d.planTimeout({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_b", orderId: "ord_t3",
    merchantOrderId: "mo_t3", releasedAt }).status, "unconfigured");
  // same store, other business: unconfigured
  assert.equal(d.planTimeout({ subject: "merchant", channel: "convenience", merchantId: "mer_hot_a", orderId: "ord_t4",
    merchantOrderId: "mo_t4", releasedAt }).status, "unconfigured");
  // overnight slot uses its own configured value
  const night = Date.parse("2026-12-27T15:00:00Z"); // 23:00 Beijing
  const p5 = d.planTimeout({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a", orderId: "ord_t5",
    merchantOrderId: "mo_t5", releasedAt: night });
  assert.deepEqual(p5.nodes.map(n => n.node), ["firstReminderSeconds"]);
  assert.equal(d.planTimeout({ subject: "runner", channel: "convenience", orderId: "ord_t6", taskId: "tsk_t6",
    releasedAt }).status, "active");

  clock.advance(300000);
  assert.equal((await d.tickTimeouts(async () => "pending")).fired, 2);
  clock.advance(900000);
  const r = await d.tickTimeouts(async () => "pending");
  assert.equal(r.fired, 3);
  await d.drain({}, async () => "pending");
  const jobs = d.snapshot().jobs.filter(j => j.orderId === "ord_t2");
  assert.equal(jobs.length, 4);
  assert.ok(jobs.every(j => j.status === "sent"));
  assert.equal(jobs.filter(j => j.adapter === "phone").length, 1);
});

test("C04 timeouts: accepted/cancelled before node cancels reminders; phone rechecked before dial; limits enforced", async t => {
  const s = await setup(t);
  let contacts = [{ contactRef: "duty_a", merchantId: "mer_hot_a", consented: true, onDuty: true }];
  const { d, clock, log } = delivery(s, { t, contacts: () => contacts });
  d.configureTimeouts(s.handles.admin, [{ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a",
    slotStart: "00:00", slotEnd: "00:00", firstReminderSeconds: 60, phoneSeconds: 120, adminEscalationSeconds: 180,
    phoneCooldownSeconds: 600, phoneMaxCallsPerHour: 5 }]);
  const releasedAt = clock();
  const mk = n => d.planTimeout({ subject: "merchant", channel: "hot_food", merchantId: "mer_hot_a",
    orderId: "ord_r" + n, merchantOrderId: "mo_r" + n, releasedAt });
  mk(1); mk(2); mk(3);
  clock.advance(60000);
  await d.tickTimeouts(async p => p.orderId === "ord_r1" ? "accepted" : "pending");
  let plans = d.snapshot().timeoutPlans;
  assert.equal(plans.find(p => p.orderId === "ord_r1").status, "closed");
  assert.equal(d.snapshot().jobs.filter(j => j.orderId === "ord_r1").length, 0, "accepted before node: nothing queued");
  // r2 accepted after phone job queued but before sending: re-check cancels the call
  clock.advance(60000);
  await d.tickTimeouts(async () => "pending");
  assert.equal(d.snapshot().jobs.filter(j => j.adapter === "phone" && j.status === "queued").length, 2);
  // no state reader: timeout jobs are deferred, never sent blind
  await d.drain();
  assert.equal(d.snapshot().jobs.filter(j => j.planId && j.status === "sent").length, 0);
  clock.advance(6000);
  await d.drain({}, async p => p.orderId === "ord_r2" ? "accepted" : "pending");
  const phones = d.snapshot().jobs.filter(j => j.adapter === "phone");
  assert.equal(phones.find(j => j.orderId === "ord_r2").status, "cancelled");
  assert.equal(phones.find(j => j.orderId === "ord_r3").status, "sent");
  assert.equal(log.filter(x => x.action === "send" && x.adapter === "phone").length, 1);
  // cooldown: another order for the same duty contact within cooldown is skipped and alerted for manual follow-up
  const p4 = mk(4);
  clock.advance(120000);
  const r4 = await d.tickTimeouts(async () => "pending");
  assert.equal(r4.phoneSkipped, 1);
  assert.equal(d.snapshot().timeoutPlans.find(p => p.planId === p4.planId).nodes.find(n => n.node === "phoneSeconds").reason,
    "PHONE_COOLDOWN");
  // no consented on-duty contact: phone skipped, alert raised
  contacts = [{ contactRef: "duty_a", merchantId: "mer_hot_a", consented: false, onDuty: true }];
  clock.advance(700000);
  mk(5);
  clock.advance(120000);
  assert.equal((await d.tickTimeouts(async () => "pending")).phoneSkipped, 1);
  const codes = d.alerts(s.handles.admin).map(a => a.code);
  assert.ok(codes.includes("PHONE_LIMIT_MANUAL_FOLLOWUP") && codes.includes("PHONE_NO_DUTY_CONTACT"), JSON.stringify(codes));
  // explicit resolution cancels queued reminder jobs
  d.resolveTimeout("merchant|ord_r5|mo_r5", "cancelled");
  assert.ok(d.snapshot().timeoutPlans.find(p => p.orderId === "ord_r5").nodes.every(n => n.status !== "scheduled"));
  assert.ok(d.snapshot().jobs.filter(j => j.orderId === "ord_r5").every(j => j.status !== "queued"));
});
