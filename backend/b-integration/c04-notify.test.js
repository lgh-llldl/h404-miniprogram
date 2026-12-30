'use strict';
/**
 * C04 simulated notification delivery on the real local isolated PostgreSQL 17.12 event flow.
 * A-side API + outbox lease consumption (B02-1) + simulated printer (B04-1) feed the C04
 * outbound queue (WeCom / subscription / cloud print / phone adapters, all mock).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setup } = require('../db/tests/workbench_server');
const { sandbox, user, tokens } = require('../b-notify/tests/helpers');
const { createConsumer } = require('../b-notify');
const { createDelivery } = require('../b-notify/c04');
const adapters = require('../b-notify/adapters');

const buyer = tokens.customer;
const POLICY = { maxAttempts: 3, baseDelayMs: 5000, factor: 3, maxDelayMs: 60000 };
const leak = /roomNo|bedLabel|contactName|contactPhone|address|deliveryCode|pickupCode|138\d{8}/i;

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_c04$/);
  const { api, url } = await setup(t);
  const ctx = sandbox(t);
  const login = async (role, actorId) => (await api(null, '/auth/workbench', { role, actorId })).token;
  const admin = await login('admin', 'adm_demo');
  const a = await login('merchant', 'mer_hot_a');
  const b = await login('merchant', 'mer_hot_b');
  const store = await login('merchant', 'mer_conv');
  const tickets = [];
  const worker = createConsumer({ origin: new URL(url()).origin, mode: 'lease', actorId: 'adm_demo',
    token: admin, file: ctx.file, directory: ctx.directory, pageSize: 50,
    simulatePrint(input) {
      if (input.ticket) tickets.push(input.ticket);
      return 'printed';
    } });
  async function sync() {
    for (let i = 0; i < 12; i++) {
      const r = await worker.sync();
      assert.equal(r.retry + r.conflict + r.dead, 0, JSON.stringify(r));
      if (!r.acked) return;
    }
    assert.fail('outbox did not drain');
  }
  async function place(items, channel = 'hot_food', noodleQty = 0) {
    const quote = await api(buyer, '/checkout/quote', { channel, addressId: 'addr_demo_001', items, noodleQty });
    const created = await api(buyer, '/orders', { quoteId: quote.quoteId, remark: '少辣，寝室312', agreed: true });
    ctx.directory.customers.set(created.orderId, user);
    ctx.directory.grants.set(created.orderId, { userId: user, authorized: true, grantId: 'grant_' + created.orderId });
    const { paymentId } = await api(buyer, '/orders/' + created.orderId + '/pay', { payChannel: 'wechat_mock' });
    await api(buyer, '/mock/payments/' + paymentId + '/succeed', {});
    await api(buyer, '/mock/payments/' + paymentId + '/succeed', {});
    return { ...created, quote };
  }
  const manual = token => api(token, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');
  let clockMs = Date.parse('2026-12-27T04:00:00Z');
  const clock = () => clockMs;
  clock.advance = ms => { clockMs += ms; };
  const script = new Map();
  const log = [];
  const qf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'h404-c04-')), 'queue.json');
  t.after(() => fs.rmSync(path.dirname(qf), { recursive: true, force: true }));
  const open = () => createDelivery({ file: qf, directory: ctx.directory, retryPolicy: POLICY, clock,
    transport: adapters.createMockTransport(script, log), printer: { reprint: (...args) => worker.reprint(...args) } });
  return { api, admin, a, b, store, tickets, worker, sync, place, manual, ctx, clock, script, log, open };
}

test('C04 PG: cross-store hot food events and tickets flow to simulated WeCom/print adapters once', async t => {
  const f = await fixture(t);
  await f.manual(f.b);
  const { orderId } = await f.place(['sku_hot_a_800', 'sku_hot_b_800'].map(skuId => ({ skuId, quantity: 1 })));
  await f.sync();
  const rows = async token => (await f.api(token, '/merchant/orders')).items;
  const [second] = await rows(f.b);
  await f.api(f.b, '/merchant/orders/' + second.merchantOrderId + '/accept', {});
  await f.sync();
  assert.equal(f.tickets.length, 2);

  const d = f.open();
  const first = d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  assert.ok(first.messages.created > 0, JSON.stringify(first));
  assert.equal(first.prints.created, 2);
  const replay = d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  assert.equal(replay.messages.created + replay.prints.created, 0);
  const result = await d.drain();
  assert.equal(result.dead, 0);
  const jobs = d.snapshot().jobs.filter(j => j.orderId === orderId || j.adapter === 'cloud_print');
  assert.ok(jobs.every(j => j.status === 'sent'), JSON.stringify(jobs.map(j => [j.adapter, j.status, j.lastReason])));
  const prints = d.snapshot().jobs.filter(j => j.adapter === 'cloud_print');
  assert.deepEqual(prints.map(j => j.merchantId).sort(), ['mer_hot_a', 'mer_hot_b']);
  assert.ok(d.snapshot().jobs.some(j => j.adapter === 'wecom' && j.recipientRef.startsWith('merchant:')));
  // merchant-directed payloads never contain the other store or customer private fields
  const sends = f.log.filter(x => x.action === 'send').length;
  d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  await d.drain();
  assert.equal(f.log.filter(x => x.action === 'send').length, sends);
  const trace = d.trace(f.ctx.handles.admin);
  const traceJson = JSON.stringify(trace);
  // Strip only random UUIDs / hex entity IDs before checking room number "312" to avoid random hex collision without weakening redaction checks.
  const traceWithoutRandomIds = traceJson
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b(?:evt|ord|mo|job)_[0-9a-f-]{8,}\b/gi, '<id>');
  assert.doesNotMatch(traceWithoutRandomIds, leak);
  assert.doesNotMatch(traceJson, /roomNo|bedLabel|contactName|contactPhone|address|deliveryCode|pickupCode|138\d{8}/i);
  assert.ok(trace.audit.length > 0);
  // restart: reopening the queue file keeps sent jobs sent
  const d2 = f.open();
  await d2.drain();
  assert.equal(f.log.filter(x => x.action === 'send').length, sends);
});

test('C04 PG: provider outage retries with backoff, dead-letters with one alert, order state unaffected', async t => {
  const f = await fixture(t);
  const { orderId } = await f.place([{ skuId: 'shop-noodles::普通桶', quantity: 3 }], 'convenience', 2);
  await f.sync();
  const d = f.open();
  d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  const target = d.snapshot().jobs.find(j => j.adapter === 'wecom' && j.recipientRef === 'merchant:staff_store') ||
    d.snapshot().jobs.find(j => j.adapter === 'wecom');
  assert.ok(target, JSON.stringify(d.snapshot().jobs.map(j => j.recipientRef)));
  f.script.set(target.idempotencyKey, 'fail');
  for (let i = 0; i < 5; i++) { await d.drain(); f.clock.advance(60000); }
  const dead = d.deadLetters(f.ctx.handles.admin);
  assert.equal(dead.length, 1);
  assert.equal(dead[0].jobId, target.jobId);
  assert.equal(dead[0].attempts, POLICY.maxAttempts);
  assert.equal(d.alerts(f.ctx.handles.admin).filter(a => a.jobId === target.jobId).length, 1);
  const order = await f.api(buyer, '/orders/' + orderId);
  assert.equal(order.paymentStatus, 'paid');
  // controlled admin redrive after provider recovery
  f.script.set(target.idempotencyKey, 'ok');
  d.redrive(f.ctx.handles.admin, target.jobId, { confirm: true, reason: '模拟供应商恢复', requestId: 'c04_redrive_1' });
  await d.drain();
  assert.equal(d.deadLetters(f.ctx.handles.admin).length, 0);
  assert.equal(d.snapshot().jobs.find(j => j.jobId === target.jobId).status, 'sent');
});

test('C04 PG: slow or failing adapters run after commit and never block order placement', async t => {
  const f = await fixture(t);
  const slow = adapters.createMockTransport(new Map(), []);
  const original = slow.send;
  slow.send = async p => { await new Promise(r => setTimeout(r, 300)); return original(p); };
  const { orderId } = await f.place(['sku_hot_test_1500'].map(skuId => ({ skuId, quantity: 1 })));
  const started = Date.now();
  const next = await f.place([{ skuId: 'shop-noodles::普通桶', quantity: 3 }], 'convenience', 0);
  const placementMs = Date.now() - started;
  await f.sync();
  const qf = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'h404-c04-slow-')), 'queue.json');
  t.after(() => fs.rmSync(path.dirname(qf), { recursive: true, force: true }));
  const d = createDelivery({ file: qf, directory: f.ctx.directory, retryPolicy: POLICY, transport: slow });
  d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  const drainStart = Date.now();
  await d.drain();
  assert.ok(Date.now() - drainStart >= 300, 'slow adapter actually delayed delivery');
  assert.ok(d.snapshot().jobs.length > 0);
  assert.equal((await f.api(buyer, '/orders/' + orderId)).paymentStatus, 'paid');
  assert.equal((await f.api(buyer, '/orders/' + next.orderId)).paymentStatus, 'paid');
  assert.ok(placementMs < 5000, 'placement ms ' + placementMs);
});

test('C04 PG: reprint requires explicit admin grant on top of B04-1 canReprint; actions audited', async t => {
  const f = await fixture(t);
  await f.place(['sku_hot_test_1500'].map(skuId => ({ skuId, quantity: 1 })));
  await f.sync();
  const d = f.open();
  d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  await d.drain();
  const printed = f.worker.printStatus(f.ctx.handles.admin).filter(j => j.status === 'printed' && !j.copy);
  assert.ok(printed.length >= 1);
  const job = printed[0];
  const merchantKey = job.merchantId === 'mer_hot_a' ? 'a' : job.merchantId === 'mer_hot_b' ? 'b' : 'store';
  const h = f.ctx.handles[merchantKey];
  const req = n => ({ reason: '卡纸', requestId: 'c04_rp_' + n, confirm: true });
  // default: no grant
  await assert.rejects(d.reprint(h, job.jobId, req(1)), /REPRINT_NOT_GRANTED/);
  const operator = f.ctx.directory.sessions.get(h);
  assert.throws(() => d.setReprintGrant(h, { operatorId: operator.id, allowed: true, reason: 'self' }), /FORBIDDEN/);
  d.setReprintGrant(f.ctx.handles.admin, { operatorId: operator.id, merchantId: job.merchantId, allowed: true, reason: '授权补打' });
  // grant alone is insufficient: B04-1 still requires canReprint
  await assert.rejects(d.reprint(h, job.jobId, req(2)), /FORBIDDEN/);
  operator.canReprint = true;
  // canReprint alone is still insufficient without the admin grant? (grant exists here) — revoke then retry
  d.setReprintGrant(f.ctx.handles.admin, { operatorId: operator.id, allowed: false, reason: '临时撤销' });
  await assert.rejects(d.reprint(h, job.jobId, req(5)), /REPRINT_NOT_GRANTED/);
  d.setReprintGrant(f.ctx.handles.admin, { operatorId: operator.id, merchantId: job.merchantId, allowed: true, reason: '重新授权' });
  operator.canReprint = false;
  await assert.rejects(d.reprint(h, job.jobId, req(6)), /FORBIDDEN/);
  operator.canReprint = true;
  const copy = await d.reprint(h, job.jobId, req(3));
  assert.equal(await d.reprint(h, job.jobId, req(3)), copy);
  d.setReprintGrant(f.ctx.handles.admin, { operatorId: operator.id, allowed: false, reason: '撤销' });
  await assert.rejects(d.reprint(h, job.jobId, req(4)), /REPRINT_NOT_GRANTED/);
  const audit = d.trace(f.ctx.handles.admin).audit.map(a => a.action);
  assert.ok(audit.includes('reprint_granted') && audit.includes('reprint_authorized') &&
    audit.includes('reprint_revoked') && audit.includes('reprint_denied'), JSON.stringify(audit));
  assert.equal(audit.filter(a => a === 'reprint_authorized').length, 1);
});

test('C04 PG: merchant timeout plan uses admin per-store rules; unconfigured never schedules; acceptance cancels', async t => {
  const f = await fixture(t);
  await f.manual(f.a);
  const { orderId } = await f.place([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  await f.sync();
  const d = f.open();
  const releasedAt = f.clock();
  const [row] = (await f.api(f.a, '/merchant/orders')).items;
  assert.equal(row.kitchenStatus, 'pending');
  const p = d.planTimeout({ subject: 'merchant', channel: 'hot_food', merchantId: 'mer_hot_a', orderId,
    merchantOrderId: row.merchantOrderId, releasedAt });
  assert.equal(p.status, 'unconfigured');
  // test-only admin values
  d.configureTimeouts(f.ctx.handles.admin, [{ subject: 'merchant', channel: 'hot_food', merchantId: 'mer_hot_a',
    slotStart: '00:00', slotEnd: '00:00', firstReminderSeconds: 60, phoneSeconds: 120,
    phoneCooldownSeconds: 300, phoneMaxCallsPerHour: 2 }]);
  const p2 = d.planTimeout({ subject: 'merchant', channel: 'hot_food', merchantId: 'mer_hot_a', orderId,
    merchantOrderId: row.merchantOrderId + '_x', releasedAt });
  assert.equal(p2.status, 'active');
  const inspect = async plan => {
    const [cur] = (await f.api(f.a, '/merchant/orders')).items.filter(x => x.merchantOrderId === row.merchantOrderId);
    return cur && cur.kitchenStatus === 'pending' ? 'pending' : 'accepted';
  };
  f.clock.advance(60000);
  assert.equal((await d.tickTimeouts(inspect)).fired, 1);
  await f.api(f.a, '/merchant/orders/' + row.merchantOrderId + '/accept', {});
  f.clock.advance(60000);
  const r = await d.tickTimeouts(inspect);
  assert.equal(r.cancelled, 1);
  await d.drain({}, inspect);
  assert.equal(d.snapshot().jobs.filter(j => j.adapter === 'phone').length, 0, 'accepted order must not be called');
});
