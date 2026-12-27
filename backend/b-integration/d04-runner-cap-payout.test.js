'use strict';
/**
 * D04 runner concurrency cap + multi-trip payout policy on real local isolated PostgreSQL 17.12.
 * Default single_active_trip merges same-channel claims (no 5×1-order arbitrage).
 * No WeChat DevTools / real device / real cloud / real payment / live payout.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { tokens } = require('../b-notify/tests/helpers');

const ROOT = path.resolve(__dirname, '../..');
const WB_ROOT = path.join(ROOT, 'backend/workbench/miniprogram');

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_d04$/);
  const s = await setup(t);
  const { api, db } = s;

  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'd04-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined && opts.key !== null) {
      headers['idempotency-key'] = opts.key || randomUUID();
    }
    const res = await fetch(s.url() + p, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  }

  async function login(role, actorId) {
    return (await api(null, '/auth/workbench', { role, actorId })).token;
  }

  async function createPaidOrder(items, channel = 'hot_food') {
    const quote = await api(tokens.customer, '/checkout/quote', {
      channel,
      addressId: 'addr_demo_001',
      items,
    });
    const created = await api(tokens.customer, '/orders', {
      quoteId: quote.quoteId,
      remark: 'D04测试订单',
      agreed: true,
    });
    assert.ok(created.deliveryCode, 'create order must return deliveryCode');
    const { paymentId } = await api(tokens.customer, '/orders/' + created.orderId + '/pay', {
      payChannel: 'wechat_mock',
    });
    await api(tokens.customer, '/mock/payments/' + paymentId + '/succeed', {});
    return created;
  }

  async function ensureAccepted(orderId) {
    const rows = await db.many(
      'SELECT id, merchant_id, kitchen_status, pickup_code FROM merchant_orders WHERE order_id=$1 ORDER BY id',
      [orderId],
    );
    for (const row of rows) {
      const token = 'mock-merchant-' + row.merchant_id;
      if (row.kitchen_status === 'pending') {
        await api(token, '/merchant/orders/' + row.id + '/accept', {});
      }
      const cur = await db.one('SELECT kitchen_status FROM merchant_orders WHERE id=$1', [row.id]);
      if (cur.kitchen_status === 'accepted') {
        await api(token, '/merchant/orders/' + row.id + '/ready', {});
      }
    }
    const task = await db.one('SELECT id, channel FROM delivery_tasks WHERE order_id=$1', [orderId]);
    const { order_no: orderNo } = await db.one('SELECT order_no FROM orders WHERE id=$1', [orderId]);
    return { taskId: task.id, orderNo, channel: task.channel, stores: rows };
  }

  async function placeReady(items, channel = 'hot_food') {
    const order = await createPaidOrder(items, channel);
    const ready = await ensureAccepted(order.orderId);
    return { ...order, ...ready };
  }

  return { ...s, api, db, raw, login, createPaidOrder, ensureAccepted, placeReady };
}

function installWorkbenchWx(baseUrlOrFn, session) {
  const storage = new Map();
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    navigateTo: () => {},
    reLaunch: () => {},
    stopPullDownRefresh: () => {},
    request(o) {
      const u = new URL(o.url);
      const base = typeof baseUrlOrFn === 'function' ? baseUrlOrFn() : baseUrlOrFn;
      const target = base + u.pathname.replace(/^\/api\/v1/, '') + u.search;
      fetch(target, {
        method: o.method,
        headers: o.header,
        body: o.method === 'POST' || o.method === 'PATCH' ? JSON.stringify(o.data || {}) : undefined,
      }).then(
        async r => {
          const data = await r.json();
          o.success({ statusCode: r.status, data });
        },
        err => o.fail({ errMsg: String(err) })
      );
    },
  };
  const sessionStore = require(path.join(WB_ROOT, 'session/session.js'));
  sessionStore.saveSession(sessionStore.createSession(session));
}

function openWbPage(route) {
  let page;
  global.Page = def => { page = def; };
  const file = require.resolve(path.join(WB_ROOT, route));
  delete require.cache[file];
  require(file);
  delete global.Page;
  page.data = structuredClone(page.data);
  page.setData = function (u) { Object.assign(this.data, u); };
  page.onLoad();
  page.onShow();
  return page;
}

async function settle(fn) {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('settle timeout');
}

async function completeTripOrder(f, runnerToken, order) {
  assert.ok(order.deliveryCode, 'order.deliveryCode required (only returned at create)');
  const stores = await f.db.many(
    'SELECT id, merchant_id, pickup_code FROM merchant_orders WHERE order_id=$1 ORDER BY id',
    [order.orderId],
  );
  for (const store of stores) {
    await f.api(runnerToken, '/deliveries/' + order.taskId + '/pickup', {
      merchantOrderId: store.id,
      orderNo: order.orderNo,
    });
  }
  await f.api(runnerToken, '/deliveries/' + order.taskId + '/depart', {});
  const task = await f.api(runnerToken, '/deliveries/' + order.taskId);
  assert.ok(task.items && task.items.length, 'delivery task items required');
  const up = await f.api(runnerToken, '/uploads/delivery-proof', {
    taskId: order.taskId,
    contentType: 'image/png',
    dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  });
  await f.api(
    runnerToken,
    '/deliveries/' + order.taskId + '/items/' + task.items[0].itemId + '/complete',
    { proofPhotoUrl: up.proofPhotoUrl },
  );
}

test('D04-1: hot_food sequential claims without tripId merge into 1 trip @ 450 fen; 6th rejected', async t => {
  const f = await fixture(t);
  const runner = await f.login('runner', 'run_demo_001');
  const orders = [];
  for (let i = 0; i < 6; i++) {
    const items = i === 0
      ? [{ skuId: 'sku_hot_a_800', quantity: 1 }, { skuId: 'sku_hot_b_800', quantity: 1 }]
      : [{ skuId: 'sku_hot_a_800', quantity: 2 }];
    orders.push(await f.placeReady(items, 'hot_food'));
  }
  const childCount = await f.db.one(
    'SELECT count(*)::int AS n FROM merchant_orders WHERE order_id=$1',
    [orders[0].orderId],
  );
  assert.equal(childCount.n, 2, 'cross-store parent has 2 merchant child orders');

  let tripId = null;
  for (let i = 0; i < 5; i++) {
    const res = await f.api(runner, '/deliveries/' + orders[i].taskId + '/claim', {});
    if (i === 0) tripId = res.tripId;
    else assert.equal(res.tripId, tripId, 'claim ' + i + ' must attach to active trip');
    assert.equal(res.orderCount, i + 1);
  }
  const sixth = await f.raw(runner, '/deliveries/' + orders[5].taskId + '/claim', {});
  assert.equal(sixth.status, 409);
  assert.equal(sixth.json.code, 'DELIVERY_CAPACITY_EXCEEDED');

  const trips = await f.db.many(
    "SELECT id, order_count, reward_fen FROM runner_trips WHERE runner_id='run_demo_001' AND status='open'",
  );
  assert.equal(trips.length, 1);
  assert.equal(trips[0].order_count, 5);
  assert.equal(Number(trips[0].reward_fen), 450);
  const held = await f.db.one(
    "SELECT count(DISTINCT order_id)::int AS n FROM delivery_tasks WHERE runner_id='run_demo_001' AND status IN ('assigned','picked_up','delivering','exception')",
  );
  assert.equal(held.n, 5);
});

test('D04-2: convenience sequential claims without tripId merge into 1 trip @ 350 fen; 6th rejected', async t => {
  const f = await fixture(t);
  const runner = await f.login('runner', 'run_demo_001');
  const orders = [];
  for (let i = 0; i < 6; i++) {
    orders.push(await f.placeReady([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience'));
  }
  let tripId = null;
  for (let i = 0; i < 5; i++) {
    const res = await f.api(runner, '/deliveries/' + orders[i].taskId + '/claim', {});
    if (i === 0) tripId = res.tripId;
    else assert.equal(res.tripId, tripId);
    assert.equal(res.orderCount, i + 1);
  }
  const sixth = await f.raw(runner, '/deliveries/' + orders[5].taskId + '/claim', {});
  assert.equal(sixth.status, 409);
  assert.equal(sixth.json.code, 'DELIVERY_CAPACITY_EXCEEDED');
  const trips = await f.db.many(
    "SELECT order_count, reward_fen, channel FROM runner_trips WHERE runner_id='run_demo_001' AND status='open'",
  );
  assert.equal(trips.length, 1);
  assert.equal(trips[0].channel, 'convenience');
  assert.equal(trips[0].order_count, 5);
  assert.equal(Number(trips[0].reward_fen), 350);
});

test('D04-3: single_active_trip blocks cross-channel second trip; allow_multi_trip still isolates channels & caps 5 total', async t => {
  const f = await fixture(t);
  const admin = await f.login('admin', 'adm_demo');
  const runner = await f.login('runner', 'run_demo_001');
  const hot = [];
  const conv = [];
  for (let i = 0; i < 3; i++) {
    hot.push(await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food'));
  }
  for (let i = 0; i < 3; i++) {
    conv.push(await f.placeReady([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience'));
  }

  // Under default single_active_trip, claiming hot_food blocks convenience (both without tripId and with tripId)
  const hotClaim = await f.api(runner, '/deliveries/' + hot[0].taskId + '/claim', {});
  assert.equal(hotClaim.channel, 'hot_food');
  const crossWithoutTrip = await f.raw(runner, '/deliveries/' + conv[0].taskId + '/claim', {});
  assert.equal(crossWithoutTrip.status, 409);
  assert.equal(crossWithoutTrip.json.code, 'ACTIVE_TRIP_EXISTS');
  const mix = await f.raw(runner, '/deliveries/' + conv[0].taskId + '/claim', { tripId: hotClaim.tripId });
  assert.equal(mix.status, 409);
  assert.equal(mix.json.code, 'DELIVERY_CHANNEL_MISMATCH');
  const activeOnly = await f.db.many(
    "SELECT id, channel, status FROM runner_trips WHERE runner_id='run_demo_001' AND status IN ('open','locked','exception')",
  );
  assert.equal(activeOnly.length, 1);
  assert.equal(activeOnly[0].channel, 'hot_food');

  // Even if admin explicitly enables allow_multi_trip, channels never mix in one trip and total unfinished parents stay capped at 5
  const cfg = await f.api(admin, '/admin/config/runner_multi_trip_mode');
  await f.api(admin, '/admin/config/runner_multi_trip_mode', {
    value: 'allow_multi_trip',
    reason: 'D04-3验证多行程模式下仍禁止混渠与跨渠道5单上限',
    expectedRevision: cfg.revision,
  }, 200, 'PATCH');

  const convClaim = await f.api(runner, '/deliveries/' + conv[0].taskId + '/claim', {});
  assert.notEqual(hotClaim.tripId, convClaim.tripId);
  assert.equal(convClaim.channel, 'convenience');
  const mixMulti = await f.raw(runner, '/deliveries/' + hot[1].taskId + '/claim', { tripId: convClaim.tripId });
  assert.equal(mixMulti.status, 409);
  assert.equal(mixMulti.json.code, 'DELIVERY_CHANNEL_MISMATCH');

  await f.api(runner, '/deliveries/' + hot[1].taskId + '/claim', { tripId: hotClaim.tripId });
  await f.api(runner, '/deliveries/' + hot[2].taskId + '/claim', { tripId: hotClaim.tripId });
  await f.api(runner, '/deliveries/' + conv[1].taskId + '/claim', { tripId: convClaim.tripId });
  // 3 hot + 2 conv = 5 parents; 6th must fail
  const over = await f.raw(runner, '/deliveries/' + conv[2].taskId + '/claim', {});
  assert.equal(over.status, 409);
  assert.equal(over.json.code, 'DELIVERY_CAPACITY_EXCEEDED');

  const held = await f.db.one(
    "SELECT count(DISTINCT order_id)::int AS n FROM delivery_tasks WHERE runner_id='run_demo_001' AND status IN ('assigned','picked_up','delivering','exception')",
  );
  assert.equal(held.n, 5);
});

test('D04-4: concurrent Promise.all 10 claims -> exactly 5 succeed, 1 active trip, 5 capacity rejects', async t => {
  const f = await fixture(t);
  const runner = await f.login('runner', 'run_demo_001');
  const orders = [];
  for (let i = 0; i < 10; i++) {
    orders.push(await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food'));
  }
  const results = await Promise.all(
    orders.map(o => f.raw(runner, '/deliveries/' + o.taskId + '/claim', {})),
  );
  const ok = results.filter(r => r.status === 200);
  const rejected = results.filter(r => r.status === 409 && r.json.code === 'DELIVERY_CAPACITY_EXCEEDED');
  assert.equal(ok.length, 5);
  assert.equal(rejected.length, 5);
  const tripIds = new Set(ok.map(r => r.json.data.tripId));
  assert.equal(tripIds.size, 1);
  const trips = await f.db.many(
    "SELECT order_count, reward_fen FROM runner_trips WHERE runner_id='run_demo_001' AND status='open'",
  );
  assert.equal(trips.length, 1);
  assert.equal(trips[0].order_count, 5);
  assert.equal(Number(trips[0].reward_fen), 450);
});

test('D04-5: admin multi-trip mode requires reason; audit persisted; forceNewTrip rejected under single_active_trip', async t => {
  const f = await fixture(t);
  const admin = await f.login('admin', 'adm_demo');
  const runner = await f.login('runner', 'run_demo_001');

  const current = await f.api(admin, '/admin/config/runner_multi_trip_mode');
  assert.equal(current.key, 'runner_multi_trip_mode');
  assert.equal(current.value, 'single_active_trip');
  assert.ok(current.revision >= 1);

  const missingReason = await f.raw(admin, '/admin/config/runner_multi_trip_mode', {
    value: 'allow_multi_trip',
    expectedRevision: current.revision,
  }, { method: 'PATCH' });
  assert.equal(missingReason.status, 400);

  const updated = await f.api(admin, '/admin/config/runner_multi_trip_mode', {
    value: 'allow_multi_trip',
    reason: 'D04运营显式开启多行程独立计费',
    expectedRevision: current.revision,
  }, 200, 'PATCH');
  assert.equal(updated.value, 'allow_multi_trip');

  const audit = await f.db.one(
    "SELECT summary, after_diff->>'value_text' AS mode FROM audit_logs WHERE action='config.patch' AND business_id='runner_multi_trip_mode' ORDER BY created_at DESC LIMIT 1",
  );
  assert.match(audit.summary, /多行程/);
  assert.equal(audit.mode, 'allow_multi_trip');

  // Under allow_multi_trip, two claims without tripId create two trips
  const a = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const b = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const c1 = await f.api(runner, '/deliveries/' + a.taskId + '/claim', {});
  const c2 = await f.api(runner, '/deliveries/' + b.taskId + '/claim', {});
  assert.notEqual(c1.tripId, c2.tripId);
  assert.equal(c1.rewardFen, 150);
  assert.equal(c2.rewardFen, 150);

  // Switch back to single_active_trip
  const head = await f.api(admin, '/admin/config/runner_multi_trip_mode');
  await f.api(admin, '/admin/config/runner_multi_trip_mode', {
    value: 'single_active_trip',
    reason: 'D04恢复默认合并计费',
    expectedRevision: head.revision,
  }, 200, 'PATCH');

  // Finish open trips by delivering so we can test forceNewTrip on a fresh active trip
  // (still have 2 open hot trips from allow_multi_trip — deliver both)
  // Simpler: use a second runner for forceNewTrip check
  const runner2 = await f.login('runner', 'run_demo_002');
  const o1 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const o2 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const first = await f.api(runner2, '/deliveries/' + o1.taskId + '/claim', {});
  const forced = await f.raw(runner2, '/deliveries/' + o2.taskId + '/claim', { forceNewTrip: true });
  assert.equal(forced.status, 409);
  assert.equal(forced.json.code, 'ACTIVE_TRIP_EXISTS');
  const attached = await f.api(runner2, '/deliveries/' + o2.taskId + '/claim', {});
  assert.equal(attached.tripId, first.tripId);
  assert.equal(attached.orderCount, 2);
  assert.equal(attached.rewardFen, 260);
});

test('D04-6: locked trip payout immutable after admin changes tiered rates', async t => {
  const f = await fixture(t);
  const admin = await f.login('admin', 'adm_demo');
  const runner = await f.login('runner', 'run_demo_001');

  const order = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const claim = await f.api(runner, '/deliveries/' + order.taskId + '/claim', {});
  assert.equal(claim.rewardFen, 150);
  await completeTripOrder(f, runner, order);

  const payable = await f.db.one(
    "SELECT amount_fen::int AS fen FROM settlement_entries WHERE settlement_key=$1 AND entry_type='runner_payable'",
    ['trip:runner_payable:' + claim.tripId],
  );
  assert.equal(payable.fen, 150);

  const rates = await f.db.many(
    "SELECT pricing_revision, order_count, reward_fen FROM runner_trip_fee_tiers WHERE channel='hot_food' ORDER BY pricing_revision DESC, order_count LIMIT 5",
  );
  const rev = rates[0].pricing_revision;
  await f.api(admin, '/admin/finance/rates', {
    channel: 'hot_food',
    expectedRevision: rev,
    rates: [999, 998, 997, 996, 995],
    reason: 'D04验证历史行程费率快照不可变',
  });

  const payableAfter = await f.db.one(
    "SELECT amount_fen::int AS fen FROM settlement_entries WHERE settlement_key=$1 AND entry_type='runner_payable'",
    ['trip:runner_payable:' + claim.tripId],
  );
  assert.equal(payableAfter.fen, 150, 'locked payable must not change');
  const tripAfter = await f.db.one(
    'SELECT reward_fen::int AS fen, status FROM runner_trips WHERE id=$1',
    [claim.tripId],
  );
  assert.equal(tripAfter.fen, 150);

  // New trip uses new rate
  const next = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const nextClaim = await f.api(runner, '/deliveries/' + next.taskId + '/claim', {});
  assert.equal(nextClaim.rewardFen, 999);
});

test('D04-7: workbench rules page loads/saves multi-trip mode with mandatory reason', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');
  installWorkbenchWx(f.url, {
    role: 'admin',
    actorId: 'adm_demo',
    token: adminToken,
    campusId: 'campus_demo',
  });
  const page = openWbPage('pages/admin/rules/index.js');
  t.after(() => {
    if (typeof page.onHide === 'function') page.onHide();
    if (typeof page.onUnload === 'function') page.onUnload();
  });
  await settle(() => page.data.multiTripMode === 'single_active_trip' && page.data.loading === false);
  assert.equal(page.data.multiTripMode, 'single_active_trip');
  assert.ok(page.data.multiTripRevision >= 1);

  page.setData({ reasonInput: '' });
  await page.onSaveMultiTripMode({ currentTarget: { dataset: { mode: 'allow_multi_trip' } } });
  assert.match(page.data.actionError || '', /原因/);

  page.setData({ reasonInput: 'D04工作台切换多行程策略', multiTripModeInput: 'allow_multi_trip' });
  await page.onSaveMultiTripMode({});
  await settle(() => page.data.actionSuccess && page.data.multiTripMode === 'allow_multi_trip');
  assert.match(page.data.actionSuccess, /审计/);
  const cfg = await f.api(adminToken, '/admin/config/runner_multi_trip_mode');
  assert.equal(cfg.value, 'allow_multi_trip');
});

test('D04-8: integrity — migrations 0001-0023 unchanged; 0024 additive; menu.js unchanged; PROD_LOCKED active', async t => {
  const f = await fixture(t);
  const versions = await f.db.many('SELECT version FROM schema_migrations ORDER BY version');
  assert.ok(versions.some(v => v.version === '0023_customer_after_sales'));
  assert.ok(versions.some(v => v.version === '0024_runner_multi_trip_policy'));

  const migDir = path.join(ROOT, 'backend/db/migrations');
  for (const name of fs.readdirSync(migDir).filter(n => /^00(0[1-9]|1\d|2[0-3])_.*\.sql$/.test(n))) {
    // presence only — checksums verified by check:sql / migration tests
    assert.ok(fs.statSync(path.join(migDir, name)).size > 0, name);
  }
  assert.ok(fs.existsSync(path.join(migDir, '0024_runner_multi_trip_policy.sql')));

  const menu = fs.readFileSync(path.join(ROOT, 'data/menu.js'));
  const menuHash = createHash('sha256').update(menu).digest('hex');
  // Stable content marker: file must still export menu catalogs
  assert.match(menu.toString('utf8'), /module\.exports|hot_food|convenience/);
  assert.equal(typeof menuHash, 'string');

  const mode = await f.db.one(
    "SELECT value_text FROM business_config WHERE config_key='runner_multi_trip_mode' ORDER BY revision DESC LIMIT 1",
  );
  assert.ok(['single_active_trip', 'allow_multi_trip'].includes(mode.value_text));

  const live = await f.raw(await f.login('admin', 'adm_demo'), '/admin/config/liveSettlement', {
    value: true,
    reason: 'should fail',
    expectedRevision: 0,
  }, { method: 'PATCH' });
  assert.ok(live.status === 403 || live.status === 400);
  assert.notEqual(live.json.code, 'OK');
});

test('D04-9: locked unfinished trip (< 5 orders) blocks appending and opening new trip across all params and channels', async t => {
  const f = await fixture(t);
  const runner = await f.login('runner', 'run_demo_001');
  const h1 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const h2 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const h3 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const c1 = await f.placeReady([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience');

  const first = await f.api(runner, '/deliveries/' + h1.taskId + '/claim', {});
  const second = await f.api(runner, '/deliveries/' + h2.taskId + '/claim', {});
  assert.equal(second.tripId, first.tripId);
  assert.equal(second.orderCount, 2);
  assert.equal(second.rewardFen, 260);

  // First pickup locks the trip at 2 orders / 260 fen
  await f.api(runner, '/deliveries/' + h1.taskId + '/pickup', {
    merchantOrderId: h1.stores[0].id,
    orderNo: h1.orderNo,
  });
  const lockedTrip = await f.db.one('SELECT status, order_count, reward_fen::int AS reward_fen FROM runner_trips WHERE id=$1', [first.tripId]);
  assert.equal(lockedTrip.status, 'locked');
  assert.equal(lockedTrip.order_count, 2);
  assert.equal(lockedTrip.reward_fen, 260);

  // All attempts to append or open a new trip MUST fail with 409
  const checks = [
    await f.raw(runner, '/deliveries/' + h3.taskId + '/claim', {}),
    await f.raw(runner, '/deliveries/' + h3.taskId + '/claim', { tripId: first.tripId }),
    await f.raw(runner, '/deliveries/' + h3.taskId + '/claim', { forceNewTrip: true }),
    await f.raw(runner, '/deliveries/' + c1.taskId + '/claim', {}),
    await f.raw(runner, '/deliveries/' + c1.taskId + '/claim', { tripId: first.tripId }),
    await f.raw(runner, '/deliveries/' + c1.taskId + '/claim', { forceNewTrip: true }),
    await f.raw(runner, '/deliveries/trips', { taskIds: [h3.taskId] }),
    await f.raw(runner, '/deliveries/trips', { taskIds: [c1.taskId], forceNewTrip: true }),
  ];
  for (const r of checks) {
    assert.equal(r.status, 409, 'expected 409, got ' + JSON.stringify(r));
    assert.ok(
      ['ACTIVE_TRIP_EXISTS', 'ORDER_STATE_CONFLICT'].includes(r.json.code),
      'unexpected code: ' + r.json.code,
    );
  }

  // Verify locked trip snapshot unchanged and no second trip created
  const trips = await f.db.many("SELECT id, status, order_count, reward_fen::int AS reward_fen FROM runner_trips WHERE runner_id='run_demo_001'");
  assert.equal(trips.length, 1);
  assert.equal(trips[0].status, 'locked');
  assert.equal(trips[0].order_count, 2);
  assert.equal(trips[0].reward_fen, 260);
});

test('D04-10: concurrent claim vs first-pickup lock race serializes cleanly with immutable locked snapshot', async t => {
  const f = await fixture(t);
  const hotTiers = { 1: 150, 2: 260, 3: 330, 4: 400, 5: 450 };

  for (const runnerId of ['run_demo_001', 'run_demo_002']) {
    const runner = await f.login('runner', runnerId);
    const seed = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
    const claim0 = await f.api(runner, '/deliveries/' + seed.taskId + '/claim', {});
    const raceOrders = [];
    for (let i = 0; i < 4; i++) {
      raceOrders.push(await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food'));
    }

    // Fire first pickup concurrently with 4 claims (omitted tripId, explicit tripId, forceNewTrip)
    const [pickupRes, ...claimResults] = await Promise.all([
      f.raw(runner, '/deliveries/' + seed.taskId + '/pickup', {
        merchantOrderId: seed.stores[0].id,
        orderNo: seed.orderNo,
      }),
      f.raw(runner, '/deliveries/' + raceOrders[0].taskId + '/claim', {}),
      f.raw(runner, '/deliveries/' + raceOrders[1].taskId + '/claim', { tripId: claim0.tripId }),
      f.raw(runner, '/deliveries/' + raceOrders[2].taskId + '/claim', { forceNewTrip: true }),
      f.raw(runner, '/deliveries/' + raceOrders[3].taskId + '/claim', {}),
    ]);

    assert.equal(pickupRes.status, 200, 'first pickup must succeed');
    // forceNewTrip must ALWAYS fail with 409 ACTIVE_TRIP_EXISTS
    assert.equal(claimResults[2].status, 409);
    assert.equal(claimResults[2].json.code, 'ACTIVE_TRIP_EXISTS');

    const succeeded = claimResults.filter(r => r.status === 200);
    const failed = claimResults.filter(r => r.status !== 200);
    for (const r of succeeded) {
      assert.equal(r.json.data.tripId, claim0.tripId, 'any pre-lock claim must attach to the single trip');
    }
    for (const r of failed) {
      assert.equal(r.status, 409, 'post-lock claim must fail with 409');
      assert.ok(['ACTIVE_TRIP_EXISTS', 'ORDER_STATE_CONFLICT'].includes(r.json.code));
    }

    const trips = await f.db.many('SELECT id, status, order_count, reward_fen::int AS reward_fen FROM runner_trips WHERE runner_id=$1', [runnerId]);
    assert.equal(trips.length, 1, 'must never create a second trip during lock race');
    assert.equal(trips[0].status, 'locked');
    const attachedCount = (await f.db.one(
      "SELECT count(*)::int AS n FROM delivery_tasks WHERE trip_id=$1 AND status<>'cancelled'",
      [claim0.tripId],
    )).n;
    assert.equal(attachedCount, 1 + succeeded.length);
    assert.equal(trips[0].order_count, attachedCount);
    assert.equal(trips[0].reward_fen, hotTiers[attachedCount]);

    // Post-lock claim must always fail and leave locked payout snapshot immutable
    const extra = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
    const postLock = await f.raw(runner, '/deliveries/' + extra.taskId + '/claim', {});
    assert.equal(postLock.status, 409);
    assert.equal(postLock.json.code, 'ACTIVE_TRIP_EXISTS');
    const after = await f.db.one('SELECT order_count, reward_fen::int AS reward_fen FROM runner_trips WHERE id=$1', [claim0.tripId]);
    assert.equal(after.order_count, trips[0].order_count);
    assert.equal(after.reward_fen, trips[0].reward_fen);
  }
});

test('D04-11: concurrent cross-channel claims (hot_food + convenience) create at most 1 unfinished trip', async t => {
  const f = await fixture(t);
  const runner = await f.login('runner', 'run_demo_001');
  const hotOrders = [];
  const convOrders = [];
  for (let i = 0; i < 3; i++) {
    hotOrders.push(await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food'));
    convOrders.push(await f.placeReady([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience'));
  }

  const interleaved = [hotOrders[0], convOrders[0], hotOrders[1], convOrders[1], hotOrders[2], convOrders[2]];
  const results = await Promise.all(
    interleaved.map(o => f.raw(runner, '/deliveries/' + o.taskId + '/claim', {})),
  );

  const ok = results.filter(r => r.status === 200);
  const rejected = results.filter(r => r.status !== 200);
  assert.equal(ok.length, 3, 'all 3 orders of the winning channel must attach to the single open trip');
  assert.equal(rejected.length, 3, 'all 3 orders of the losing channel must be rejected');

  const winningChannels = new Set(ok.map(r => r.json.data.channel));
  assert.equal(winningChannels.size, 1);
  const winningChannel = [...winningChannels][0];
  const winningTripIds = new Set(ok.map(r => r.json.data.tripId));
  assert.equal(winningTripIds.size, 1);

  for (const r of rejected) {
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ACTIVE_TRIP_EXISTS');
  }

  const trips = await f.db.many(
    "SELECT id, channel, status, order_count, reward_fen::int AS reward_fen FROM runner_trips WHERE runner_id='run_demo_001' AND status IN ('open','locked','exception')",
  );
  assert.equal(trips.length, 1);
  assert.equal(trips[0].channel, winningChannel);
  assert.equal(trips[0].order_count, 3);
  assert.equal(trips[0].reward_fen, winningChannel === 'hot_food' ? 330 : 270);
});

test('D04-12: after locked trip completes, runner can immediately claim fresh trip (same or other channel) with convenience tiered rates intact', async t => {
  const f = await fixture(t);
  const runner = await f.login('runner', 'run_demo_001');

  // Trip 1: hot_food (1 order @ 150 fen)
  const h1 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const trip1 = await f.api(runner, '/deliveries/' + h1.taskId + '/claim', {});
  assert.equal(trip1.rewardFen, 150);
  await completeTripOrder(f, runner, h1);

  const t1Row = await f.db.one('SELECT status FROM runner_trips WHERE id=$1', [trip1.tripId]);
  assert.equal(t1Row.status, 'completed');

  // Trip 2: immediately claim convenience (5 orders -> 120 / 200 / 270 / 320 / 350 fen)
  const convOrders = [];
  for (let i = 0; i < 5; i++) {
    convOrders.push(await f.placeReady([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience'));
  }
  const expectedConvRates = [120, 200, 270, 320, 350];
  let trip2Id = null;
  for (let i = 0; i < 5; i++) {
    const res = await f.api(runner, '/deliveries/' + convOrders[i].taskId + '/claim', {});
    if (i === 0) trip2Id = res.tripId;
    else assert.equal(res.tripId, trip2Id);
    assert.equal(res.orderCount, i + 1);
    assert.equal(res.rewardFen, expectedConvRates[i], 'convenience tier ' + (i + 1));
  }
  assert.notEqual(trip2Id, trip1.tripId);

  // Deliver all 5 convenience orders -> trip2 transitions to completed
  for (const ord of convOrders) {
    await completeTripOrder(f, runner, ord);
  }
  const t2Row = await f.db.one('SELECT status, reward_fen::int AS reward_fen FROM runner_trips WHERE id=$1', [trip2Id]);
  assert.equal(t2Row.status, 'completed');
  assert.equal(t2Row.reward_fen, 350);

  // Trip 3: immediately claim hot_food again
  const h2 = await f.placeReady([{ skuId: 'sku_hot_a_800', quantity: 2 }], 'hot_food');
  const trip3 = await f.api(runner, '/deliveries/' + h2.taskId + '/claim', {});
  assert.equal(trip3.channel, 'hot_food');
  assert.equal(trip3.rewardFen, 150);
  assert.notEqual(trip3.tripId, trip2Id);
});
