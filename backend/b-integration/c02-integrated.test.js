'use strict';
/**
 * C02 four-role integrated tests on the A12 + B merge.
 * Builds on B03-1 fixture patterns; focuses on A12+B integration:
 * buyPass combined payment, unified envelope/requestId, concurrent claim,
 * RBAC/privacy, reverse ledger idempotency, and PROD_LOCKED invariants.
 * Env: real local isolated PostgreSQL 17.12; payment/notify/print remain mock.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { sandbox, user, tokens } = require('../b-notify/tests/helpers');
const { createConsumer } = require('../b-notify');
const { localOnly, simulationOnly } = require('../db/runtime');

const buyer = tokens.customer;
const privateFields = /roomNo|bedLabel|contactName|contactPhone|address|deliveryCode|pickupCode/i;

async function fixture(t, simulate) {
  assert.match(
    process.env.H404_PG_TEST_DATABASE_URL || '',
    /@127\.0\.0\.1:\d+\/h404_pgtest_c0\d+$/
  );
  const { api, url } = await setup(t);
  const ctx = sandbox(t);
  const login = async (role, actorId) => (await api(null, '/auth/workbench', { role, actorId })).token;
  const admin = await login('admin', 'adm_demo');
  const a = await login('merchant', 'mer_hot_a');
  const b = await login('merchant', 'mer_hot_b');
  const store = await login('merchant', 'mer_conv');
  const runner = await login('runner', 'run_demo_001');
  const other = await login('runner', 'run_demo_002');
  const tickets = [];
  const worker = createConsumer({
    origin: new URL(url()).origin,
    mode: 'lease',
    actorId: 'adm_demo',
    token: admin,
    file: ctx.file,
    directory: ctx.directory,
    pageSize: 50,
    simulatePrint(input) {
      const result = simulate ? simulate(input) : 'printed';
      if (result === 'printed' && input.ticket) tickets.push(input.ticket);
      return result;
    }
  });
  const box = role => worker.inbox(ctx.handles[role]);
  const trace = () => worker.trace(ctx.handles.admin);
  async function sync() {
    for (let i = 0; i < 12; i++) {
      const r = await worker.sync();
      assert.equal(r.retry + r.conflict + r.dead, 0, JSON.stringify([r, trace().issues]));
      if (!r.acked) return;
    }
    assert.fail('outbox did not drain');
  }
  async function raw(token, path, body, method) {
    const res = await fetch(url() + path, {
      method: method || (body ? 'POST' : 'GET'),
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
        'x-request-id': 'C02-Tester-13000000000',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
    });
    const json = await res.json();
    return { status: res.status, json };
  }
  async function pay(path) {
    const { paymentId } = await api(buyer, path + '/pay', { payChannel: 'wechat_mock' });
    const once = () => api(buyer, '/mock/payments/' + paymentId + '/succeed', {});
    await once();
    await once();
    return paymentId;
  }
  async function place(items, channel = 'hot_food', noodleQty = 0, extra = {}) {
    const quote = await api(buyer, '/checkout/quote', {
      channel, addressId: 'addr_demo_001', items, noodleQty, ...extra
    });
    const created = await api(buyer, '/orders', {
      quoteId: quote.quoteId, remark: '少辣，寝室312', agreed: true
    });
    ctx.directory.customers.set(created.orderId, user);
    ctx.directory.grants.set(created.orderId, {
      userId: user, authorized: true, grantId: 'grant_' + created.orderId
    });
    await pay('/orders/' + created.orderId);
    return { ...created, quote };
  }
  const manual = token =>
    api(token, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');
  const remaining = async channel => {
    const me = await api(buyer, '/membership/me');
    const row = me.items.find(x => x.channel === channel);
    assert.ok(row, 'missing membership channel ' + channel + ' in ' + JSON.stringify(me));
    return row;
  };
  return {
    api, raw, url, login, admin, a, b, store, runner, other,
    tickets, box, trace, sync, pay, place, manual, remaining, ctx
  };
}

test('C02 PROD_LOCKED and simulation flags remain enforced after A12+B merge', () => {
  assert.throws(() => localOnly({ APP_ENV: 'prod' }), /PROD_LOCKED/);
  assert.throws(() => localOnly({ NODE_ENV: 'production' }), /PROD_LOCKED/);
  assert.throws(() => simulationOnly({ H404_LIVE_PAYMENT_ENABLED: '1' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_PRINT_MODE: 'live' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_VOICE_MODE: 'live' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_WECOM_MODE: 'live' }), /INVALID_DEPLOY_CONFIG/);
  assert.equal(process.env.H404_LIVE_PAYMENT_ENABLED, '0');
  assert.equal(process.env.H404_PAYMENT_PROVIDER, 'mock');
});

test('C02 buyPass cross-store hot food: combined pay, two tickets, envelope, privacy, 150 payable', async t => {
  const { api, raw, admin, a, b, runner, other, tickets, box, trace, sync, place, manual, remaining } =
    await fixture(t);
  await manual(b);

  const items = ['sku_hot_a_800', 'sku_hot_b_800'].map(skuId => ({ skuId, quantity: 1 }));
  const { orderId, deliveryCode, quote } = await place(items, 'hot_food', 0, { buyPass: true });
  assert.equal(quote.deliveryFeeFen, 0);
  assert.equal(quote.passFen, 399);
  assert.equal(quote.totalFen, 1999);

  await sync();
  assert.equal(tickets.length, 1);
  assert.match(tickets[0], /跨店测试 A/);
  assert.doesNotMatch(tickets[0], /跨店测试 B|会员/); assert.match(tickets[0], /订单号  /); assert.match(tickets[0], /送达    .*312/);

  const mine = async token => (await api(token, '/merchant/orders')).items;
  const [first] = await mine(a);
  const [second] = await mine(b);
  assert.deepEqual([first.kitchenStatus, second.kitchenStatus], ['accepted', 'pending']);
  assert.doesNotMatch(JSON.stringify(first), /roomNo|contactPhone|(?<![0-9a-f])312(?![0-9a-f])|跨店测试 B|membershipPurchaseId/);

  const act = (row, action) => '/merchant/orders/' + row.merchantOrderId + '/' + action;
  await api(a, act(second, 'accept'), {}, 403);
  for (let i = 0; i < 2; i++) await api(b, act(second, 'accept'), {}, 200, 'POST', 'c02_accept_b');
  await sync();
  assert.equal(tickets.length, 2);
  assert.match(tickets[1], /跨店测试 B/);
  assert.doesNotMatch(tickets[1], /跨店测试 A/); assert.match(tickets[1], /订单号  /);

  const okEnv = await raw(admin, '/admin/orders');
  assert.equal(okEnv.status, 200);
  assert.equal(okEnv.json.code, 'OK');
  assert.equal(typeof okEnv.json.requestId, 'string');
  assert.ok(okEnv.json.requestId.length > 0);
  assert.doesNotMatch(JSON.stringify(okEnv.json), /password|stack|PG_|SQLSTATE|BEGIN/i);

  const forbidden = await raw(a, '/admin/orders');
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.code, 'FORBIDDEN');
  assert.equal(typeof forbidden.json.requestId, 'string');
  assert.equal(forbidden.json.data, null);

  const anon = await raw(null, '/merchant/orders');
  assert.equal(anon.status, 401);
  assert.equal(anon.json.code, 'UNAUTHORIZED');
  assert.equal(typeof anon.json.requestId, 'string');

  assert.equal((await remaining('hot_food')).active, true);
  assert.equal((await remaining('convenience')).active, false);

  for (const row of [first, second]) await api(row === first ? a : b, act(row, 'ready'), {});
  await sync();
  const pool = (await api(runner, '/deliveries/available')).items;
  assert.equal(pool.length, 1);
  assert.equal(pool[0].merchantCount, 2);
  assert.doesNotMatch(JSON.stringify(pool), privateFields);
  const path = '/deliveries/' + pool[0].taskId;
  const [winner, loser] = await Promise.all([
    raw(runner, path + '/claim', {}),
    raw(other, path + '/claim', {}),
  ]);
  assert.deepEqual([winner.status, loser.status].sort(), [200, 409]);
  const claimed = winner.status === 200 ? winner : loser;
  assert.equal(claimed.json.code, 'OK');
  assert.equal(typeof claimed.json.requestId, 'string');

  let token = runner;
  for (const row of [first, second]) {
    const detail = await api(token, '/orders/' + orderId);
    assert.ok(detail.address);
    await api(token, path + '/pickup', {
      merchantOrderId: row.merchantOrderId, orderNo: row.orderNo
    });
    if (row === first) {
      await api(token, '/auth/logout', {});
      await api(token, '/deliveries/trips', null, 401);
      token = (await api(null, '/auth/workbench', { role: 'runner', actorId: 'run_demo_001' })).token;
      const { items } = await api(token, '/deliveries/trips');
      assert.doesNotMatch(JSON.stringify(items), privateFields);
      const task = items[0].tasks[0];
      assert.deepEqual([task.pickedStores.length, task.pendingStores.length], [1, 1]);
    }
  }

  const task = await api(token, path);
  assert.equal(task.status, 'picked_up');
  await api(token, path + '/depart', {});
  const finish = path + '/items/' + task.items[0].itemId + '/complete';
  await api(token, finish, {}, 400);
  const up1 = await api(token, '/uploads/delivery-proof', { taskId: task.taskId, contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
  for (let i = 0; i < 2; i++) await api(token, finish, { proofPhotoUrl: up1.proofPhotoUrl }, 200, 'POST', 'c02_finish');
  await api(token, finish, { proofPhotoUrl: up1.proofPhotoUrl }, 409);
  await sync();

  assert.equal((await api(buyer, '/orders/' + orderId)).deliveryStatus, 'delivered');
  assert.equal(box('customer').filter(m => m.purpose === 'delivered').length, 1);
  assert.doesNotMatch(JSON.stringify(trace()), privateFields);

  await api(other, '/admin/finance/ledger', null, 403);
  const ledger = await api(admin, '/admin/finance/ledger');
  assert.deepEqual(
    ledger.items.filter(e => e.entry_type === 'runner_payable').map(e => Number(e.amount_fen)),
    [150]
  );
  console.log('C02 buyPass hot', {
    events: trace().events.length,
    tickets: tickets.length,
    unconfigured: ledger.unconfigured?.length
  });
});

test('C02 convenience separated from hot: pass, noodles, channel isolation, 120 payable', async t => {
  const { api, admin, store, runner, tickets, box, sync, place, pay, remaining } = await fixture(t);
  const channel = 'convenience';

  const pass = await api(buyer, '/membership/purchases', { channel, agreed: true });
  await pay('/membership/purchases/' + pass.purchaseId);
  await sync();
  assert.equal(tickets.length, 0);

  const conv = await remaining(channel);
  assert.equal(conv.active, true);
  assert.equal(conv.remainingFreeNoodleUses, 5);
  assert.equal((await remaining('hot_food')).active, false);

  const items = [{ skuId: 'shop-noodles::普通桶', quantity: 5 }];
  const { orderId, deliveryCode, quote } = await place(items, channel, 5);
  assert.deepEqual([quote.noodleServiceFeeFen, quote.deliveryFeeFen], [0, 0]);
  assert.equal((await remaining(channel)).remainingFreeNoodleUses, 0);
  await sync();
  assert.equal(tickets.length, 1);
  assert.match(tickets[0], /冲泡 5 份/);
  assert.doesNotMatch(tickets[0], /会员|免费/); assert.match(tickets[0], /订单号  /);

  const [row] = (await api(store, '/merchant/orders')).items;
  assert.equal(row.items[0].noodleServiceQty, 5);
  await api(store, '/merchant/orders/' + row.merchantOrderId + '/ready', {});
  await sync();

  // Available pool is channel-scoped by task payload; convenience must not appear as hot_food
  const allPool = (await api(runner, '/deliveries/available')).items;
  assert.equal(allPool.length, 1);
  assert.equal(allPool[0].channel, 'convenience');
  assert.doesNotMatch(JSON.stringify(allPool), privateFields);

  const path = '/deliveries/' + allPool[0].taskId;
  await api(runner, path + '/claim', {});
  await api(runner, path + '/pickup', {
    merchantOrderId: row.merchantOrderId, orderNo: row.orderNo
  });
  await api(runner, path + '/depart', {});
  const task = await api(runner, path);
  const finish = path + '/items/' + task.items[0].itemId + '/complete';
  const up2 = await api(runner, '/uploads/delivery-proof', { taskId: task.taskId, contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
  await api(runner, finish, { proofPhotoUrl: up2.proofPhotoUrl });
  await api(runner, finish, { proofPhotoUrl: up2.proofPhotoUrl }, 409);
  await sync();

  assert.equal((await api(buyer, '/orders/' + orderId)).deliveryStatus, 'delivered');
  assert.equal(box('customer').filter(m => m.purpose === 'delivered').length, 1);
  const ledger = await api(admin, '/admin/finance/ledger');
  assert.deepEqual(
    ledger.items.filter(e => e.entry_type === 'runner_payable').map(e => Number(e.amount_fen)),
    [120]
  );

  const sixth = await api(buyer, '/checkout/quote', {
    channel, addressId: 'addr_demo_001',
    items: [{ skuId: 'shop-noodles::普通桶', quantity: 1 }], noodleQty: 1
  });
  assert.equal(sixth.noodleServiceFeeFen, 100);
  console.log('C02 convenience', { tickets: tickets.length, sixth: sixth.noodleServiceFeeFen });
});

test('C02 pre-accept refund + post-accept admin review + reverse ledger no runner payable', async t => {
  const { api, admin, a, runner, tickets, sync, place, manual } = await fixture(t);
  await manual(a);

  // Pre-accept auto refund (manual mode keeps kitchen pending)
  const first = await place([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  await sync();
  const refund = await api(buyer, '/orders/' + first.orderId + '/refund', { reason: 'C02模拟取消' });
  assert.deepEqual([refund.status, refund.amountFen], ['succeeded', 1700]);
  await sync();
  assert.equal((await api(buyer, '/orders/' + first.orderId)).paymentStatus, 'refunded');
  assert.equal((await api(runner, '/deliveries/available')).items.length, 0);
  assert.equal(tickets.length, 0);

  // Post-accept: accept first so kitchen is accepted, then refund enters review
  const second = await place([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  await sync();
  const [row] = (await api(a, '/merchant/orders')).items.filter(x => x.orderId === second.orderId);
  assert.equal(row.kitchenStatus, 'pending');
  await api(a, '/merchant/orders/' + row.merchantOrderId + '/accept', {});
  await sync();
  assert.equal(tickets.length, 1);
  assert.equal(
    (await api(a, '/merchant/orders')).items.find(x => x.orderId === second.orderId).kitchenStatus,
    'accepted'
  );

  const pending = await api(buyer, '/orders/' + second.orderId + '/refund', { reason: 'C02接单后取消' });
  assert.equal(pending.status, 'pending_review', JSON.stringify(pending));
  assert.ok(pending.refundId);
  await api(admin, '/admin/refunds/' + pending.refundId + '/approve', { reason: 'C02审核退款' });
  await sync();

  const after = await api(buyer, '/orders/' + second.orderId);
  assert.ok(
    after.paymentStatus === 'refunded' || after.paymentStatus === 'refund_pending' ||
      after.orderStatus === 'cancelled' || after.deliveryStatus === 'cancelled',
    JSON.stringify(after)
  );
  assert.equal((await api(runner, '/deliveries/available')).items.length, 0);

  const ledger = await api(admin, '/admin/finance/ledger');
  assert.equal(ledger.items.filter(e => e.entry_type === 'runner_payable').length, 0);
  console.log('C02 refunds', {
    pre: refund.status,
    post: pending.status,
    paymentStatus: after.paymentStatus
  });
});

test('C02 admin config/rates readable; merchant/runner forbidden; error body redacted', async t => {
  const { raw, admin, a, runner } = await fixture(t);

  // Keyed config read (OpenAPI: /admin/config/{key}); demo is the safe readable key
  const config = await raw(admin, '/admin/config/demo');
  assert.equal(config.status, 200);
  assert.equal(config.json.code, 'OK');
  assert.equal(typeof config.json.requestId, 'string');
  assert.doesNotMatch(JSON.stringify(config.json), /password|private_key|BEGIN |stack|SQLSTATE/i);

  // GET /admin/finance/rates is not implemented as a collection read (404);
  // rates snapshot is embedded in /admin/finance/ledger (A07/A08).
  const ratesMissing = await raw(admin, '/admin/finance/rates');
  assert.equal(ratesMissing.status, 404);
  assert.equal(typeof ratesMissing.json.requestId, 'string');
  assert.equal(typeof ratesMissing.json.code, 'string');
  const ledger = await raw(admin, '/admin/finance/ledger');
  assert.equal(ledger.status, 200);
  assert.equal(ledger.json.code, 'OK');
  assert.equal(typeof ledger.json.requestId, 'string');
  assert.ok(ledger.json.data && ledger.json.data.rates !== undefined, JSON.stringify(ledger.json.data));
  assert.doesNotMatch(JSON.stringify(ledger.json), /password|private_key|BEGIN |stack|SQLSTATE/i);

  // livePayment config must stay rejected (PROD_LOCKED / closed switch)
  const live = await raw(admin, '/admin/config/livePayment');
  assert.ok([400, 403].includes(live.status), live.status + JSON.stringify(live.json));
  assert.equal(typeof live.json.requestId, 'string');
  assert.equal(typeof live.json.code, 'string');

  for (const token of [a, runner, buyer]) {
    const denied = await raw(token, '/admin/config/demo');
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'FORBIDDEN');
    assert.equal(denied.json.data, null);
    assert.equal(typeof denied.json.requestId, 'string');
  }

  const bad = await raw(buyer, '/checkout/quote', { channel: 'hot_food', items: [] });
  assert.ok([400, 422].includes(bad.status), bad.status + JSON.stringify(bad.json));
  assert.equal(typeof bad.json.code, 'string');
  assert.equal(typeof bad.json.requestId, 'string');
  assert.doesNotMatch(JSON.stringify(bad.json), /at |stack|SQLSTATE|password|PG_/i);
  console.log('C02 admin/rbac', {
    config: config.json.code,
    ratesEmbedded: Array.isArray(ledger.json.data.rates) ? ledger.json.data.rates.length : typeof ledger.json.data.rates,
    ratesCollection: ratesMissing.status,
    live: live.json.code,
    bad: bad.json.code
  });
});
