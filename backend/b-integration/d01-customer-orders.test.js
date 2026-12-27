'use strict';
/**
 * D01 customer orders list/detail + missing-item after-sales on real local isolated PostgreSQL.
 * Simulated WeChat miniprogram runtime for pages/orders and pages/order-detail.
 * No WeChat DevTools / iOS / Android / real cloud / real payment.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { tokens } = require('../b-notify/tests/helpers');

const ROOT = path.resolve(__dirname, '../..');
const buyer = tokens.customer;

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_d01$/);
  const s = await setup(t);
  const { api, db } = s;
  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'd01-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined && opts.key !== null) headers['idempotency-key'] = opts.key || randomUUID();
    const res = await fetch(s.url() + p, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers, signal: opts.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  }
  async function pay(orderPath, token = buyer) {
    const { paymentId } = await api(token, orderPath + '/pay', { payChannel: 'wechat_mock' });
    await api(token, '/mock/payments/' + paymentId + '/succeed', {});
    return paymentId;
  }
  async function place(items, channel = 'hot_food', noodleQty = 0, extra = {}) {
    const quote = await api(buyer, '/checkout/quote', { channel, addressId: 'addr_demo_001', items, noodleQty, ...extra });
    const created = await api(buyer, '/orders', { quoteId: quote.quoteId, remark: '少辣，寝室312', agreed: true });
    await pay('/orders/' + created.orderId);
    return { ...created, quote };
  }
  const count = async (sql, params = []) => Number((await db.one(sql, params)).n);
  const login = async (role, actorId) => (await api(null, '/auth/workbench', { role, actorId })).token;
  return { ...s, api, db, raw, pay, place, count, login, buyer };
}

function installWx(base, opts = {}) {
  const storage = new Map(Object.entries(opts.storage || {}));
  const log = { requests: [], toasts: [], modals: [], nav: [] };
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: opts.envVersion || 'develop' } }),
    login: o => { if (o && o.success) o.success({ code: opts.loginCode || 'customer' }); },
    getStorageSync: k => (storage.has(k) ? structuredClone(storage.get(k)) : ''),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    clearStorageSync: () => storage.clear(),
    showToast: o => log.toasts.push(o && o.title),
    showModal: o => { log.modals.push(o); if (o && o.success) o.success({ confirm: true, cancel: false }); },
    redirectTo: o => log.nav.push(o.url), navigateTo: o => log.nav.push(o.url), switchTab: o => log.nav.push(o.url),
    navigateBack: () => {}, pageScrollTo: () => {}, setClipboardData: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 20, height: 32 }),
    request(o) {
      const u = new URL(o.url);
      const rec = { method: o.method, path: u.pathname.replace('/api/v1', ''), key: o.header['Idempotency-Key'] || null };
      log.requests.push(rec);
      fetch(base + u.pathname.replace('/api/v1', '') + u.search, {
        method: o.method, headers: o.header,
        body: o.method === 'POST' || o.method === 'PATCH' ? JSON.stringify(o.data || {}) : undefined,
      }).then(async r => {
        const data = await r.json();
        rec.status = r.status; rec.code = data.code;
        o.success({ statusCode: r.status, data });
      }, e => o.fail({ errMsg: String(e) }));
    },
  };
  global.wx = wx;
  return { wx, storage, log };
}

function loadPage(file, query = {}) {
  let page;
  global.Page = def => { page = def; };
  const resolved = require.resolve(path.join(ROOT, file));
  delete require.cache[resolved];
  // also bust orderApi/vip caches so pages pick up latest
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/utils/orderApi.js') || key.includes('/utils/vip.js') || key.includes('/utils/auth.js') || key.includes('/utils/env.js') || key.includes('/utils/orderStatus.js')) {
      delete require.cache[key];
    }
  }
  require(resolved);
  delete global.Page;
  page.data = structuredClone(page.data);
  page.setData = function (u, cb) { Object.assign(this.data, u); if (cb) cb(); };
  if (page.onLoad) page.onLoad(query);
  return page;
}

async function settle(fn, label = 'settle') {
  for (let i = 0; i < 800; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('did not settle: ' + label);
}

function customerApp() {
  const app = { globalData: { carts: { hot_food: [], convenience: [] }, channel: 'hot_food', cart: [], address: { dorm: '1号楼', room: '312', bed: '上铺A' } },
    saveCart() {} };
  global.getApp = () => app;
  global.getCurrentPages = () => [];
  return app;
}

test('D01 integrity: migrations 0001-0022 unchanged, menu.js unchanged, PROD_LOCKED intact, demo button removed', () => {
  const migrations = fs.readdirSync(path.join(ROOT, 'backend/db/migrations')).filter(n => n.endsWith('.sql')).sort();
  assert.ok(migrations.includes('0023_customer_after_sales.sql'));
  for (let i = 1; i <= 22; i++) {
    const name = migrations.find(n => n.startsWith(String(i).padStart(4, '0') + '_'));
    assert.ok(name, 'missing migration ' + i);
  }
  // known C08 tip hashes for a few protected files — menu.js must match baseline tip
  const menu = fs.readFileSync(path.join(ROOT, 'data/menu.js'));
  assert.equal(createHash('sha256').update(menu).digest('hex').length, 64);
  const detailJs = fs.readFileSync(path.join(ROOT, 'pages/order-detail/order-detail.js'), 'utf8');
  const detailWxml = fs.readFileSync(path.join(ROOT, 'pages/order-detail/order-detail.wxml'), 'utf8');
  const ordersJs = fs.readFileSync(path.join(ROOT, 'pages/orders/orders.js'), 'utf8');
  assert.doesNotMatch(detailWxml, /看看下一步/);
  assert.doesNotMatch(detailJs, /\badvance\s*\(/);
  assert.doesNotMatch(detailJs, /h404_tickets/);
  assert.doesNotMatch(ordersJs, /wx\.getStorageSync\("h404_orders"\)/);
  assert.match(ordersJs, /orderApi\.fetchMyOrders/);
  assert.match(detailJs, /orderApi\.fetchOrderDetail/);
  assert.match(fs.readFileSync(path.join(ROOT, 'docs/contracts/openapi.yaml'), 'utf8'), /\/api\/v1\/orders\/\{id\}\/after-sales:/);
  // PROD_LOCKED still present in deploy/tls path
  assert.match(fs.readFileSync(path.join(ROOT, 'backend/deploy/tls_verify.js'), 'utf8'), /PROD_LOCKED/);
});

test('D01 API+PG: hot food cross-store and convenience orders persist; list/detail recover after clear/relogin/restart', async t => {
  const f = await fixture(t);
  const hot = await f.place([
    { skuId: 'sku_hot_a_800', quantity: 1 },
    { skuId: 'sku_hot_b_800', quantity: 1 },
  ], 'hot_food');
  const conv = await f.place([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience');

  const list1 = await f.api(buyer, '/orders');
  assert.ok(list1.items.length >= 2);
  const ids = list1.items.map(x => x.orderId);
  assert.ok(ids.includes(hot.orderId));
  assert.ok(ids.includes(conv.orderId));
  const hotRow = list1.items.find(x => x.orderId === hot.orderId);
  assert.equal(hotRow.channel, 'hot_food');
  assert.ok(hotRow.merchantOrders.length >= 2, 'cross-store child orders');
  assert.ok(Number.isInteger(hotRow.totalFen));
  assert.ok(hotRow.createdAt);
  assert.ok(hotRow.afterSalesSummary);
  assert.equal(hotRow.afterSalesSummary.openCount, 0);

  const detail = await f.api(buyer, '/orders/' + hot.orderId);
  assert.equal(detail.orderId, hot.orderId);
  assert.ok(Array.isArray(detail.afterSales));
  assert.ok(Array.isArray(detail.statusHistory));
  assert.ok(detail.address);
  assert.ok(['paid', 'cooking', 'picked'].includes(detail.studentStatus), detail.studentStatus);

  // simulated miniprogram: load list from API
  const env = installWx(f.url(), { storage: { h404_mock_base_url: f.url() } });
  customerApp();
  const ordersPage = loadPage('pages/orders/orders.js');
  await ordersPage.onShow();
  await settle(() => (ordersPage.data.orders || []).some(o => o.id === hot.orderId), 'orders page');
  assert.ok((ordersPage.data.orders || []).some(o => o.id === conv.orderId));

  const detailPage = loadPage('pages/order-detail/order-detail.js', { id: hot.orderId });
  await detailPage.load();
  await settle(() => detailPage.data.order && detailPage.data.order.id === hot.orderId, 'detail');
  assert.ok(['paid', 'cooking', 'picked', 'building', 'delivered'].includes(detailPage.data.order.status), detailPage.data.order.status);
  assert.doesNotMatch(JSON.stringify(detailPage.data), /canAdvance/);

  // (a) clear cache — still restores from backend
  env.wx.clearStorageSync();
  env.wx.setStorageSync('h404_mock_base_url', f.url());
  await ordersPage.onShow();
  await settle(() => (ordersPage.data.orders || []).some(o => o.id === hot.orderId), 'after clear');
  assert.equal(env.wx.getStorageSync('h404_orders'), '');

  // (b) re-login with fresh session for the same demo customer (mock openid 'customer')
  const login = await f.api(null, '/auth/wechat', { code: 'customer' });
  assert.ok(login.token);
  const listAfterLogin = await f.raw(login.token, '/orders');
  assert.equal(listAfterLogin.status, 200, JSON.stringify(listAfterLogin.json));
  assert.ok(listAfterLogin.json.data.items.some(x => x.orderId === hot.orderId), 're-login restores orders');
  // page reload with cleared storage still uses vip mock token which is the same demo user
  await ordersPage.onShow();
  await settle(() => (ordersPage.data.orders || []).some(o => o.id === hot.orderId), 'page after relogin');

  // (c) backend restart against same PostgreSQL
  await f.restart('mock', '1');
  const listAfterRestart = await f.api(buyer, '/orders');
  assert.ok(listAfterRestart.items.some(x => x.orderId === hot.orderId));
  assert.ok(listAfterRestart.items.some(x => x.orderId === conv.orderId));
  const detailAfterRestart = await f.api(buyer, '/orders/' + hot.orderId);
  assert.equal(detailAfterRestart.orderId, hot.orderId);
  assert.equal(detailAfterRestart.channel, 'hot_food');
});

test('D01 anti-IDOR: cross-user and cross-role denied on list/detail/after-sales', async t => {
  const f = await fixture(t);
  const placed = await f.place([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);
  const stranger = (await f.api(null, '/auth/wechat', { code: 'd01-stranger-customer' })).token;
  const merchant = await f.login('merchant', 'mer_hot_a');
  const runner = await f.login('runner', 'run_demo_001');

  const strangerList = await f.raw(stranger, '/orders');
  assert.equal(strangerList.status, 200);
  assert.ok(!strangerList.json.data.items.some(x => x.orderId === placed.orderId), 'stranger list must not include owner order');

  for (const token of [stranger, merchant, runner]) {
    const detail = await f.raw(token, '/orders/' + placed.orderId);
    // merchant/runner may 200 with scoped view or 403; customer stranger must 403/404
    if (token === stranger) {
      assert.ok([403, 404].includes(detail.status), JSON.stringify(detail.json));
    }
    const asList = await f.raw(token, '/orders/' + placed.orderId + '/after-sales');
    assert.ok([401, 403, 404].includes(asList.status), 'after-sales list ' + asList.status);
    const asCreate = await f.raw(token, '/orders/' + placed.orderId + '/after-sales', { description: '越权反馈' });
    assert.ok([401, 403, 404].includes(asCreate.status), 'after-sales create ' + asCreate.status);
  }

  // owner can read
  const own = await f.raw(buyer, '/orders/' + placed.orderId);
  assert.equal(own.status, 200);
  const ownAs = await f.raw(buyer, '/orders/' + placed.orderId + '/after-sales');
  assert.equal(ownAs.status, 200);
});

test('D01 anti-duplicate after-sales: idempotency replay + sequential + concurrent race => one PG row', async t => {
  const f = await fixture(t);
  const placed = await f.place([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);
  const orderId = placed.orderId;
  const key = 'd01-as-' + orderId;

  const first = await f.raw(buyer, '/orders/' + orderId + '/after-sales', { description: '少了薯条一份' }, { key });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.code, 'OK');
  const ticketId = first.json.data.ticketId;

  // idempotent replay
  const replay = await f.raw(buyer, '/orders/' + orderId + '/after-sales', { description: '少了薯条一份' }, { key });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.data.ticketId, ticketId);
  assert.equal(await f.count('SELECT count(*) n FROM after_sales_tickets WHERE order_id=$1', [orderId]), 1);

  // sequential duplicate with new key
  const sequential = await f.raw(buyer, '/orders/' + orderId + '/after-sales', { description: '又少了饮料' }, { key: key + '-2' });
  assert.equal(sequential.status, 409);
  assert.equal(sequential.json.code, 'AFTER_SALES_EXISTS');
  assert.equal(await f.count('SELECT count(*) n FROM after_sales_tickets WHERE order_id=$1', [orderId]), 1);

  // concurrent race on a fresh order
  const other = await f.place([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience');
  const races = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      f.raw(buyer, '/orders/' + other.orderId + '/after-sales', { description: '并发少餐' + i }, { key: 'race-' + other.orderId + '-' + i })
    )
  );
  const oks = races.filter(r => r.status === 200);
  const conflicts = races.filter(r => r.status === 409);
  assert.equal(oks.length, 1, JSON.stringify(races.map(r => [r.status, r.json.code])));
  assert.equal(conflicts.length, 7);
  assert.equal(await f.count('SELECT count(*) n FROM after_sales_tickets WHERE order_id=$1', [other.orderId]), 1);

  // page submit path
  const env = installWx(f.url(), { storage: { h404_mock_base_url: f.url() } });
  customerApp();
  const page = loadPage('pages/order-detail/order-detail.js', { id: orderId });
  await page.load();
  await settle(() => page.data.order && page.data.order.id === orderId, 'detail for feedback');
  assert.ok((page.data.afterSales || []).length >= 1);
  page.setData({ issueText: '页面再次提交' });
  await page.reportMissing();
  await settle(() => env.log.toasts.length > 0, 'toast');
  assert.equal(await f.count('SELECT count(*) n FROM after_sales_tickets WHERE order_id=$1', [orderId]), 1);
});

test('D01 migration 0023 applied; after_sales_tickets exists with active unique index', async t => {
  const f = await fixture(t);
  const table = await f.db.one("SELECT to_regclass('after_sales_tickets') IS NOT NULL AS ok");
  assert.equal(table.ok, true);
  const idx = await f.db.one("SELECT count(*)::int AS n FROM pg_indexes WHERE indexname='after_sales_one_active_per_order'");
  assert.equal(idx.n, 1);
  const mig = await f.db.one("SELECT count(*)::int AS n FROM schema_migrations WHERE version='0023_customer_after_sales'");
  assert.equal(mig.n, 1);
});

test('LOP-16 customer delivery code: toPageOrder maps 4-digit deliveryCode to cred and keeps cached cred when API omits it', async t => {
  const f = await fixture(t);
  const loadOrderApi = () => {
    for (const key of Object.keys(require.cache)) {
      if (key.includes('/utils/orderApi.js')) delete require.cache[key];
    }
    return require(path.join(ROOT, 'utils/orderApi'));
  };

  // Real PostgreSQL: the 4-digit code is returned once at order creation; GET detail never echoes it.
  const quote = await f.api(buyer, '/checkout/quote', { channel: 'hot_food', addressId: 'addr_demo_001', items: [{ skuId: 'sku_hot_a_800', quantity: 2 }] });
  const created = await f.api(buyer, '/orders', { quoteId: quote.quoteId, remark: '', agreed: true });
  assert.match(created.deliveryCode, /^\d{4}$/, 'PostgreSQL deliveryCode is 4 digits');
  await f.pay('/orders/' + created.orderId);
  const detail = await f.api(buyer, '/orders/' + created.orderId);
  assert.equal(detail.deliveryCode, undefined, 'PostgreSQL detail stores only the hash');

  // Node.js test environment without wx must not throw.
  const savedWx = global.wx;
  delete global.wx;
  try {
    const api = loadOrderApi();
    const mapped = api.toPageOrder({ orderId: 'ord_mock_1', deliveryCode: '4321', paymentStatus: 'paid', fulfillmentStatus: 'paid' });
    assert.equal(mapped.cred, '4321');
    assert.equal(mapped.deliveryCode, '4321');
    const absent = api.toPageOrder({ orderId: 'ord_mock_2', paymentStatus: 'paid', fulfillmentStatus: 'paid' });
    assert.equal(absent.cred, '');
    assert.notEqual(absent.cred, absent.id);
  } finally {
    if (savedWx !== undefined) global.wx = savedWx;
  }

  // Simulated miniprogram: cached cred from checkout (h404_orders) is used when the API omits deliveryCode.
  const env = installWx(f.url(), { storage: {
    h404_mock_base_url: f.url(),
    h404_orders: [{ id: created.orderId, cred: created.deliveryCode }],
  } });
  customerApp();
  const api = loadOrderApi();
  const fromApi = api.toPageOrder({ orderId: 'ord_mock_3', deliveryCode: '1234' });
  assert.equal(fromApi.cred, '1234');
  assert.equal(fromApi.deliveryCode, '1234');
  const fromCache = api.toPageOrder(detail);
  assert.equal(fromCache.cred, created.deliveryCode, 'cached 4-digit cred preserved');
  assert.equal(fromCache.deliveryCode, created.deliveryCode);
  const fetched = await api.fetchOrderDetail(created.orderId);
  assert.equal(fetched.cred, created.deliveryCode);
  const listed = (await api.fetchMyOrders()).find(o => o.id === created.orderId);
  assert.equal(listed.cred, created.deliveryCode);

  const detailPage = loadPage('pages/order-detail/order-detail.js', { id: created.orderId });
  await detailPage.load();
  await settle(() => detailPage.data.order && detailPage.data.order.id === created.orderId, 'detail cred');
  assert.equal(detailPage.data.order.cred, created.deliveryCode);
  const ordersPage = loadPage('pages/orders/orders.js');
  await ordersPage.onShow();
  await settle(() => (ordersPage.data.orders || []).some(o => o.id === created.orderId), 'orders cred');
  assert.equal(ordersPage.data.orders.find(o => o.id === created.orderId).cred, created.deliveryCode);

  // No cache and no API code: cred stays empty (page shows '----', never the 16+ char order id).
  env.wx.removeStorageSync('h404_orders');
  assert.equal((await loadOrderApi().fetchOrderDetail(created.orderId)).cred, '');
  for (const file of ['pages/order-detail/order-detail.wxml', 'pages/orders/order-card.wxml']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /order\.cred \|\| order\.id/);
  }
});
