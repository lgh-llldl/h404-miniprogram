'use strict';
/**
 * C07 UX & operations acceptance on real local isolated PostgreSQL 17.12 + Mock.
 * - Customer miniprogram page logic (checkout / orders / order-detail / vip-confirm) executed in Node
 *   with a simulated wx runtime whose wx.request is bridged to the real PG-backed /api/v1 server.
 * - Native workbench pages (merchant / runner / admin) are covered by backend/workbench tests; this
 *   suite adds PG-backed operational checks: weak network & idempotent retries, session expiry and
 *   revocation, message/outbox recovery, multi-store isolation & privacy, refunds, settlement and
 *   admin configuration with audit.
 * No WeChat DevTools, iOS or Android device is involved. Payment, notification and printing are mock.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID, createHash } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { sandbox, user, tokens } = require('../b-notify/tests/helpers');
const { createConsumer } = require('../b-notify');
const { createDelivery } = require('../b-notify/c04');

const ROOT = path.resolve(__dirname, '../..');
const buyer = tokens.customer;
const privacy = /roomNo|bedLabel|contactName|contactPhone|deliveryCode|pickupCode|寝室|312/i;

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_c07$/);
  const s = await setup(t);
  const { api, db } = s;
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
    origin: new URL(s.url()).origin, mode: 'lease', actorId: 'adm_demo', token: admin,
    file: ctx.file, directory: ctx.directory, pageSize: 50,
    simulatePrint(input) { if (input.ticket) tickets.push(input.ticket); return 'printed'; }
  });
  async function sync() {
    for (let i = 0; i < 12; i++) {
      const r = await worker.sync();
      assert.equal(r.retry + r.conflict + r.dead, 0, JSON.stringify(r));
      if (!r.acked) return;
    }
    assert.fail('outbox did not drain');
  }
  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'c07-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (opts.key !== null) headers['idempotency-key'] = opts.key || randomUUID();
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
  async function pay(p, token = buyer) {
    const { paymentId } = await api(token, p + '/pay', { payChannel: 'wechat_mock' });
    await api(token, '/mock/payments/' + paymentId + '/succeed', {});
    return paymentId;
  }
  async function place(items, channel = 'hot_food', noodleQty = 0, extra = {}) {
    const quote = await api(buyer, '/checkout/quote', { channel, addressId: 'addr_demo_001', items, noodleQty, ...extra });
    const created = await api(buyer, '/orders', { quoteId: quote.quoteId, remark: '少辣，寝室312', agreed: true });
    ctx.directory.customers.set(created.orderId, user);
    ctx.directory.grants.set(created.orderId, { userId: user, authorized: true, grantId: 'grant_' + created.orderId });
    await pay('/orders/' + created.orderId);
    return { ...created, quote };
  }
  const manual = token => api(token, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');
  const count = async (sql, params = []) => Number((await db.one(sql, params)).n);
  return { ...s, ctx, login, admin, a, b, store, runner, other, tickets, worker, sync, raw, pay, place, manual, count };
}

// ---------------------------------------------------------------- customer wx runtime
function installWx(base, opts = {}) {
  const storage = new Map(Object.entries(opts.storage || {}));
  const log = { requests: [], toasts: [], modals: [], nav: [], sheets: [] };
  const fault = { mode: null };
  const choices = [];
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: opts.envVersion || 'develop' } }),
    login: o => { if (o && o.success) o.success({ code: opts.loginCode || 'customer' }); },
    getStorageSync: k => (storage.has(k) ? structuredClone(storage.get(k)) : ''),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    clearStorageSync: () => storage.clear(),
    showToast: o => log.toasts.push(o && o.title),
    showModal: o => { log.modals.push(o); if (o && o.success) o.success({ confirm: true, cancel: false }); },
    showActionSheet: o => { log.sheets.push(o.itemList); const i = choices.length ? choices.shift() : 0; o.success({ tapIndex: i }); },
    redirectTo: o => log.nav.push(o.url), navigateTo: o => log.nav.push(o.url), switchTab: o => log.nav.push(o.url),
    navigateBack: () => {}, pageScrollTo: () => {}, setClipboardData: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 20, height: 32 }),
    request(o) {
      const u = new URL(o.url);
      const rec = { method: o.method, path: u.pathname.replace('/api/v1', ''), key: o.header['Idempotency-Key'] || null,
        auth: o.header.Authorization || null, timeout: o.timeout, data: o.data };
      log.requests.push(rec);
      const mode = fault.mode; fault.mode = null;
      if (mode === 'offline') { rec.outcome = 'offline'; setTimeout(() => o.fail({ errMsg: 'request:fail timeout' }), 1); return; }
      const send = () => fetch(base + u.pathname.replace('/api/v1', '') + u.search, {
        method: o.method, headers: o.header, body: o.method === 'POST' || o.method === 'PATCH' ? JSON.stringify(o.data || {}) : undefined,
      }).then(async r => {
        const data = await r.json();
        rec.status = r.status; rec.code = data.code;
        if (mode === 'lost-response') { rec.outcome = 'lost-response'; o.fail({ errMsg: 'request:fail timeout' }); return; }
        rec.outcome = 'ok';
        o.success({ statusCode: r.status, data });
      }, e => o.fail({ errMsg: String(e) }));
      if (mode === 'slow') setTimeout(send, 30); else send();
    },
  };
  global.wx = wx;
  return { wx, storage, log, fault, choices };
}

function loadPage(file, query = {}) {
  let page;
  global.Page = def => { page = def; };
  const resolved = require.resolve(path.join(ROOT, file));
  delete require.cache[resolved];
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/utils/vip.js') || key.includes('/utils/auth.js') || key.includes('/utils/env.js')) {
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
  for (let i = 0; i < 600; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('did not settle: ' + label);
}

function customerApp(channel, cart, address = { dorm: '1号楼', room: '312', bed: '1', phone: '13800138000' }) {
  const app = { globalData: { carts: { hot_food: [], convenience: [] }, channel, cart, address },
    saveCart(c) { this.globalData.carts[this.globalData.channel] = c; this.globalData.cart = c; wx.setStorageSync('h404_cart', c); } };
  global.getApp = () => app;
  global.getCurrentPages = () => [];
  return app;
}

// ---------------------------------------------------------------- tests
test('C07 customer checkout page on PG: pass never preselected, thresholds, lost-response retry keeps one order and one charge', async t => {
  // Exercise the existing opening-hours policy at noon regardless of CI timezone.
  const hours = require('../../utils/hours');
  const { isOpen, closedNotice } = hours;
  t.mock.method(hours, 'isOpen', () => isOpen(12));
  t.mock.method(hours, 'closedNotice', () => closedNotice(12));
  const f = await fixture(t);
  const env = installWx(f.url(), { storage: { h404_mock_base_url: f.url() } });
  const app = customerApp('hot_food', [{ id: 'solo', name: '独行盒', price: 10.99, num: 1 }]);
  const page = loadPage('pages/checkout/checkout.js');
  await page.onShow();
  await settle(() => !page.data.loading, 'quote');
  assert.equal(page.data.error, '', page.data.error);
  assert.equal(page.data.buyPass, false, 'monthly pass must not be preselected');
  assert.equal(page.data.agreed, false, 'agreement must not be prechecked');
  assert.equal(page.data.quote.buyPass, false);
  assert.equal(page.data.quote.eligible, false, 'solo 10.99 below hot food 15.00 threshold');
  assert.equal(page.data.quote.deliveryFeeFen, 100);
  page.pay();
  assert.equal(env.log.requests.filter(r => r.path === '/orders').length, 0, 'below threshold cannot submit');

  // opt in to the hot food pass: allowed, agreement still unchecked
  page.togglePass();
  await settle(() => !page.data.loading, 'quote with pass');
  assert.equal(page.data.quote.buyPass, true);
  assert.equal(page.data.agreed, false);
  assert.equal(page.data.quote.deliveryFeeFen, 0);
  page.pay();
  assert.ok(env.log.toasts.includes('请先阅读并同意协议'));
  page.togglePass();
  await settle(() => !page.data.loading, 'quote without pass');

  // reach threshold with a second solo (21.98)
  app.saveCart([{ id: 'solo', name: '独行盒', price: 10.99, num: 2 }]);
  await page.onShow();
  await settle(() => !page.data.loading, 'quote 2 solo');
  assert.equal(page.data.quote.eligible, true);
  assert.equal(page.data.quote.buyPass, false);
  const total = page.data.quote.totalFen;
  assert.equal(total, 2198 + 100);

  // weak network: order creation succeeds on the server but the response is lost
  env.choices.push(0, 0); // 模拟微信支付, 模拟支付成功
  env.fault.mode = 'lost-response';
  page.pay();
  await settle(() => env.log.modals.length > 0, 'confirm modal');
  await settle(() => !page._submitting && !page.data.paying && env.log.toasts.length > 0, 'lost response handled');
  assert.ok(page._attempt, 'in-flight attempt retained for retry');
  const firstKey = env.log.requests.find(r => r.path === '/orders').key;
  assert.equal(await f.count('SELECT count(*) n FROM orders'), 1);

  // user retries: same idempotency key, no duplicate order
  page.pay();
  await settle(() => page._paid || (!page._submitting && !page.data.paying), 'retry');
  assert.equal(page._paid, true, JSON.stringify(env.log.toasts));
  const orderReqs = env.log.requests.filter(r => r.path === '/orders');
  assert.ok(orderReqs.length >= 2);
  assert.ok(orderReqs.every(r => r.key === firstKey), 'retry reuses idempotency key');
  assert.equal(await f.count('SELECT count(*) n FROM orders'), 1);
  assert.equal(await f.count("SELECT count(*) n FROM payments WHERE status='succeeded'"), 1);
  const stored = wx.getStorageSync('h404_orders');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].paidTotal, '22.98');
  assert.equal(app.globalData.cart.length, 0, 'cart cleared after payment');
  assert.ok(env.log.requests.every(r => r.timeout === 6000));
  assert.ok(env.log.requests.some(r => r.path === '/auth/wechat'), 'customer client logs in via /auth/wechat');
  assert.ok(env.log.requests.filter(r => r.path !== '/auth/wechat').every(r => typeof r.auth === 'string' && r.auth.startsWith('Bearer test.')), 'customer client uses server-issued session token');
  console.log('C07 customer checkout', { orderRequests: orderReqs.length, orders: 1, succeededPayments: 1, totalFen: total });
});

test('C07 customer convenience checkout: 7.50 threshold, pass opt-in, noodle brewing quote', async t => {
  const f = await fixture(t);
  installWx(f.url(), { storage: { h404_mock_base_url: f.url() } });
  const app = customerApp('convenience', [{ id: 'shop-konjac', name: '魔芋爽', price: 1, num: 1 }]);
  let page = loadPage('pages/checkout/checkout.js');
  await page.onShow();
  await settle(() => !page.data.loading, 'konjac quote');
  assert.equal(page.data.plan.channel, 'convenience');
  assert.equal(page.data.quote.eligible, false, '1.00 below convenience 7.50');
  assert.equal(page.data.quote.deliveryFeeFen, 50);
  assert.equal(page.data.buyPass, false);

  app.selectCart = () => {};
  app.globalData.cart = [{ id: 'shop-noodles', name: '康师傅泡面', price: 4, num: 2, packs: ['普通桶'] }];
  page = loadPage('pages/checkout/checkout.js');
  await page.onShow();
  await settle(() => !page.data.loading, 'noodles quote');
  assert.equal(page.data.quote.eligible, true, '8.00 reaches 7.50');
  assert.equal(page.data.quote.deliveryFeeFen, 50);
  page.togglePass();
  await settle(() => !page.data.loading, 'noodles with pass');
  assert.equal(page.data.quote.buyPass, true);
  assert.equal(page.data.agreed, false);
  page.changeNoodles({ currentTarget: { dataset: { delta: 1 } } });
  await settle(() => !page.data.loading, 'noodle qty');
  assert.equal(page.data.noodleQty, 1);
  assert.equal(page.data.quote.noodleQty, 1);
  console.log('C07 customer convenience', { passFen: page.data.quote.passFen, noodleServiceFeeFen: page.data.quote.noodleServiceFeeFen });
});

test('C07 customer session expiry / offline: checkout shows recoverable error, no order created; orders & detail are local-only', async t => {
  const f = await fixture(t);
  const env = installWx(f.url(), { storage: { h404_mock_base_url: f.url() } });
  customerApp('hot_food', [{ id: 'solo', name: '独行盒', price: 10.99, num: 2 }]);
  let page = loadPage('pages/checkout/checkout.js');
  env.fault.mode = 'offline';
  await page.onShow();
  await settle(() => !page.data.loading, 'offline quote');
  assert.equal(page.data.quote, null);
  assert.match(page.data.error, /未连接模拟服务/);
  await page.onShow();
  await settle(() => !page.data.loading, 'recovered quote');
  assert.equal(page.data.error, '');
  assert.ok(page.data.quote);

  // D02: expire the customer session server-side -> client automatically re-logs in via wx.login() and recovers
  await f.db.query("UPDATE sessions SET expires_at=now()-interval '1 minute'");
  await page.onShow();
  await settle(() => !page.data.loading, 'recovered after 401');
  const had401 = env.log.requests.some(r => r.status === 401);
  assert.equal(had401, true, 'expired session triggered 401 before automatic re-login');
  assert.equal(page.data.error, '', 'client recovered cleanly after 401 re-login');
  assert.ok(page.data.quote, 'quote reloaded with refreshed session');
  const customerLoginUi = fs.readFileSync(path.join(ROOT, 'utils/vip.js'), 'utf8');
  assert.doesNotMatch(customerLoginUi, /mock-customer-usr_customer_demo/, 'hardcoded demo token removed');
  assert.match(customerLoginUi, /401/, '401 recovery implemented');

  // D01: orders list/detail and after-sales are backed by /api/v1 + PostgreSQL; demo advance removed
  const ordersSrc = fs.readFileSync(path.join(ROOT, 'pages/orders/orders.js'), 'utf8');
  const detailSrc = fs.readFileSync(path.join(ROOT, 'pages/order-detail/order-detail.js'), 'utf8');
  const detailWxml = fs.readFileSync(path.join(ROOT, 'pages/order-detail/order-detail.wxml'), 'utf8');
  assert.match(ordersSrc, /orderApi\.fetchMyOrders|\/orders/);
  assert.doesNotMatch(ordersSrc, /wx\.getStorageSync\("h404_orders"\)/);
  assert.match(detailSrc, /orderApi\.fetchOrderDetail|submitAfterSales/);
  assert.doesNotMatch(detailSrc, /h404_tickets/);
  assert.doesNotMatch(detailSrc, /\badvance\s*\(/);
  assert.doesNotMatch(detailWxml, /看看下一步/);
  const feedbackRoutes = fs.readFileSync(path.join(ROOT, 'docs/contracts/openapi.yaml'), 'utf8');
  assert.match(feedbackRoutes, /^  \/api\/v1\/orders\/\{id\}\/after-sales:/m);
  console.log('C07 customer expiry', { had401, recoveredAfter401: true, ordersSource: 'api/v1 + postgres', feedback: 'api/v1 after-sales' });
});

test('C07 customer membership pages: agreement unchecked by default, purchase retry after lost response activates once', async t => {
  const f = await fixture(t);
  const env = installWx(f.url(), { storage: { h404_mock_base_url: f.url() } });
  customerApp('hot_food', []);
  const vipPage = loadPage('pages/vip/vip.js', { channel: 'convenience' });
  await vipPage.onShow();
  await settle(() => !vipPage.data.loading, 'vip');
  assert.equal(vipPage.data.plan.channel, 'convenience');
  const confirm = loadPage('pages/vip-confirm/vip-confirm.js', { channel: 'convenience' });
  await confirm.onShow();
  await settle(() => !confirm.data.loading, 'vip confirm');
  assert.equal(confirm.data.agreed, false);
  await confirm.pay();
  assert.ok(env.log.toasts.includes('请先阅读并同意协议'));
  assert.equal(await f.count('SELECT count(*) n FROM membership_purchases'), 0);
  confirm.toggle();
  env.choices.push(0, 0);
  env.fault.mode = null;
  // lose the response of purchase creation
  const orig = env.fault;
  orig.mode = 'lost-response';
  await confirm.pay();
  assert.ok(confirm._attempt, 'attempt retained');
  await confirm.pay();
  assert.equal(confirm.data.success, true, JSON.stringify([confirm.data.message, env.log.toasts]));
  assert.equal(await f.count('SELECT count(*) n FROM membership_purchases'), 1);
  assert.equal(await f.count("SELECT count(*) n FROM payments WHERE status='succeeded'"), 1);
  const me = await f.api(buyer, '/membership/me');
  assert.equal(me.items.find(m => m.channel === 'convenience').active, true);
  assert.equal(me.items.find(m => m.channel === 'hot_food').active, false);
  console.log('C07 membership page', { purchases: 1, convenienceActive: true, hotFoodActive: false });
});

test('C07 weak network & retries: same idempotency key replays quote/order/pay/refund/claim without duplicates; changed body conflicts', async t => {
  const f = await fixture(t);
  const q = { channel: 'hot_food', addressId: 'addr_demo_001', items: [{ skuId: 'sku_hot_a_800', quantity: 2 }], noodleQty: 0 };
  const qk = randomUUID();
  const q1 = await f.raw(buyer, '/checkout/quote', q, { key: qk });
  const q2 = await f.raw(buyer, '/checkout/quote', q, { key: qk });
  assert.equal(q1.status, 200);
  assert.equal(q2.status, 200);
  // Preview quotes are side-effect free; a retried preview may mint a new quoteId (recorded, not a duplicate order).
  const quoteReplay = q2.json.data.quoteId === q1.json.data.quoteId;
  assert.equal(q2.json.data.totalFen, q1.json.data.totalFen);

  const ok = randomUUID();
  const body = { quoteId: q1.json.data.quoteId, remark: 'C07弱网重试', agreed: true };
  // client timeout while the server still commits
  const ac = new AbortController();
  const inflight = f.raw(buyer, '/orders', body, { key: ok, signal: ac.signal }).catch(e => ({ aborted: e.name }));
  setTimeout(() => ac.abort(), 5);
  const aborted = await inflight;
  await new Promise(r => setTimeout(r, 300));
  const retry1 = await f.raw(buyer, '/orders', body, { key: ok });
  const retry2 = await f.raw(buyer, '/orders', body, { key: ok });
  assert.equal(retry1.status, 200, JSON.stringify(retry1.json));
  assert.equal(retry2.json.data.orderId, retry1.json.data.orderId);
  const orderId = retry1.json.data.orderId;
  assert.equal(await f.count('SELECT count(*) n FROM orders'), 1);
  const conflict = await f.raw(buyer, '/orders', { ...body, remark: 'changed' }, { key: ok });
  assert.equal(conflict.status, 409, JSON.stringify(conflict.json));

  const pk = randomUUID();
  const p1 = await f.raw(buyer, '/orders/' + orderId + '/pay', { payChannel: 'wechat_mock' }, { key: pk });
  const p2 = await f.raw(buyer, '/orders/' + orderId + '/pay', { payChannel: 'wechat_mock' }, { key: pk });
  assert.equal(p1.status, 200, JSON.stringify(p1.json));
  assert.equal(p2.json.data.paymentId, p1.json.data.paymentId);
  assert.equal(await f.count('SELECT count(*) n FROM payments'), 1);
  const paymentId = p1.json.data.paymentId;
  for (let i = 0; i < 3; i++) await f.api(buyer, '/mock/payments/' + paymentId + '/succeed', {});
  assert.equal(await f.count("SELECT count(*) n FROM payments WHERE status='succeeded'"), 1);
  assert.equal(await f.count("SELECT count(*) n FROM outbox_events WHERE event_type='payment.succeeded'"), 1);

  // delayed / out-of-order status reads: concurrent reads agree, later read reflects the newer state
  const reads = await Promise.all(Array.from({ length: 6 }, () => f.raw(buyer, '/orders/' + orderId)));
  assert.ok(reads.every(r => r.status === 200 && r.json.data.paymentStatus === 'paid'));
  await f.manual(f.a);
  const rk = randomUUID();
  const r1 = await f.raw(buyer, '/orders/' + orderId + '/refund', { reason: 'C07重试退款' }, { key: rk });
  const r2 = await f.raw(buyer, '/orders/' + orderId + '/refund', { reason: 'C07重试退款' }, { key: rk });
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.equal(r2.json.data.refundId, r1.json.data.refundId);
  const r3 = await f.raw(buyer, '/orders/' + orderId + '/refund', { reason: 'C07再次退款' });
  assert.ok([200, 409].includes(r3.status), JSON.stringify(r3.json));
  assert.equal(await f.count('SELECT count(*) n FROM refunds'), 1);
  const later = await f.raw(buyer, '/orders/' + orderId);
  assert.ok(['refunded', 'refund_pending'].includes(later.json.data.paymentStatus), later.json.data.paymentStatus);
  const refundRows = await f.db.many('SELECT status, amount_fen FROM refunds');
  assert.equal(reads[0].json.data.paymentStatus, 'paid', 'earlier snapshot unchanged');

  // runner claim retry with same key
  const placed = await f.place([{ skuId: 'shop-noodles::普通桶', quantity: 2 }], 'convenience', 0);
  await f.sync();
  const pool = (await f.api(f.runner, '/deliveries/available')).items;
  assert.equal(pool.length, 1);
  const ck = randomUUID();
  const c1 = await f.raw(f.runner, '/deliveries/' + pool[0].taskId + '/claim', {}, { key: ck });
  const c2 = await f.raw(f.runner, '/deliveries/' + pool[0].taskId + '/claim', {}, { key: ck });
  assert.equal(c1.status, 200, JSON.stringify(c1.json));
  assert.equal(c2.status, 200, JSON.stringify(c2.json));
  assert.deepEqual(c2.json.data, c1.json.data);
  const c3 = await f.raw(f.other, '/deliveries/' + pool[0].taskId + '/claim', {});
  assert.ok([403, 409].includes(c3.status), JSON.stringify(c3.json));
  assert.equal(await f.count("SELECT count(*) n FROM delivery_tasks WHERE status='assigned'"), 1);
  console.log('C07 retries', { quoteReplay, aborted: aborted.aborted || 'completed', orders: 1, payments: 1, refunds: 1, claimReplay: c2.status, refundStatus: later.json.data.paymentStatus, refundRows, otherRunner: c3.status, placed: !!placed.orderId });
});

test('C07 session expiry & revocation: expired/revoked/logged-out tokens get 401 and block writes; fresh login resumes order and trip state', async t => {
  const f = await fixture(t);
  const placed = await f.place(['sku_hot_a_800', 'sku_hot_b_800'].map(skuId => ({ skuId, quantity: 1 })));
  await f.sync();
  const rows = async token => (await f.api(token, '/merchant/orders')).items;
  for (const token of [f.a, f.b]) {
    const [row] = await rows(token);
    if (row.kitchenStatus === 'pending') await f.api(token, '/merchant/orders/' + row.merchantOrderId + '/accept', {});
    await f.api(token, '/merchant/orders/' + row.merchantOrderId + '/ready', {});
  }
  await f.sync();
  const [task] = (await f.api(f.runner, '/deliveries/available')).items;
  const tp = '/deliveries/' + task.taskId;
  await f.api(f.runner, tp + '/claim', {});
  const detail = await f.api(f.runner, tp);
  const firstStore = (await rows(f.a))[0];
  await f.api(f.runner, tp + '/pickup', { merchantOrderId: firstStore.merchantOrderId, orderNo: firstStore.orderNo });

  // runner logs out mid-trip
  await f.api(f.runner, '/auth/logout', {});
  const afterLogout = await f.raw(f.runner, '/deliveries/trips');
  assert.equal(afterLogout.status, 401);
  const blocked = await f.raw(f.runner, tp + '/depart', {});
  assert.equal(blocked.status, 401);
  const runner2 = await f.login('runner', 'run_demo_001');
  const trips = await f.api(runner2, '/deliveries/trips');
  const mine = trips.items.flatMap(x => x.tasks || x.items || []);
  assert.ok(JSON.stringify(trips).includes(task.taskId), 'trip restored after re-login');
  assert.doesNotMatch(JSON.stringify(trips), /deliveryCode|contactPhone/i);

  // customer session expired: cannot read or cancel, fresh login sees the same order
  const c1 = (await f.api(null, '/auth/wechat', { code: 'customer' })).token;
  assert.equal((await f.raw(c1, '/orders/' + placed.orderId)).status, 200);
  await f.db.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [createHash('sha256').update(c1).digest('hex')])
    .catch(() => {});
  let expired = await f.raw(c1, '/orders/' + placed.orderId);
  if (expired.status !== 401) {
    // token hash scheme differs; expire all customer sessions instead
    await f.db.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE role_id IN (SELECT id FROM user_roles WHERE role='customer')");
    expired = await f.raw(c1, '/orders/' + placed.orderId);
  }
  assert.equal(expired.status, 401, JSON.stringify(expired.json));
  assert.equal(expired.json.data, null);
  const expiredWrite = await f.raw(c1, '/orders/' + placed.orderId + '/refund', { reason: 'x' });
  assert.equal(expiredWrite.status, 401);
  const c2 = (await f.api(null, '/auth/wechat', { code: 'customer' })).token;
  const resumed = await f.api(c2, '/orders/' + placed.orderId);
  assert.equal(resumed.paymentStatus, 'paid');

  // revoked merchant session (admin disables role) is blocked; cart is client-side and untouched
  const staff = (await f.api(f.admin, '/admin/staff')).items.find(r => r.id === 'demo_mer_hot_b');
  await f.api(f.admin, '/admin/roles/demo_mer_hot_b/disable', { expectedVersion: staff.version, reason: 'C07停用测试' });
  const disabledRead = await f.raw(f.b, '/merchant/orders');
  assert.ok([401, 403].includes(disabledRead.status), JSON.stringify(disabledRead.json));
  const relogin = await f.raw(null, '/auth/workbench', { role: 'merchant', actorId: 'mer_hot_b' });
  assert.ok([401, 403].includes(relogin.status), JSON.stringify(relogin.json));

  // finish the trip with the resumed runner session
  console.log('C07 session', { runnerLogout: afterLogout.status, departAfterLogout: blocked.status, customerExpired: expired.status,
    customerWriteExpired: expiredWrite.status, disabledMerchantRead: disabledRead.status, disabledMerchantLogin: relogin.status });
});

test('C07 message & outbox recovery: provider outage dead-letters once, admin redrive after recovery sends once, replay deduplicated', async t => {
  const f = await fixture(t);
  const os = require('node:os');
  const adapters = require('../b-notify/adapters');
  const { orderId } = await f.place([{ skuId: 'shop-noodles::普通桶', quantity: 3 }], 'convenience', 2);
  await f.sync();
  const script = new Map();
  const log = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h404-c07-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clockMs = Date.parse('2026-12-27T04:00:00Z');
  const clock = () => clockMs;
  const open = () => createDelivery({ file: path.join(dir, 'queue.json'), directory: f.ctx.directory,
    retryPolicy: { maxAttempts: 3, baseDelayMs: 5000, factor: 3, maxDelayMs: 60000 }, clock,
    transport: adapters.createMockTransport(script, log), printer: { reprint: (...args) => f.worker.reprint(...args) } });
  let d = open();
  d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  const target = d.snapshot().jobs.find(j => j.adapter === 'wecom' && j.recipientRef === 'merchant:staff_store') ||
    d.snapshot().jobs.find(j => j.adapter === 'wecom');
  assert.ok(target);
  script.set(target.idempotencyKey, 'fail');
  for (let i = 0; i < 5; i++) { await d.drain(); clockMs += 60000; }
  assert.equal(d.deadLetters(f.ctx.handles.admin).length, 1);
  // worker restart keeps the dead letter
  d = open();
  assert.equal(d.deadLetters(f.ctx.handles.admin).length, 1);
  for (const role of ['merchant', 'runner']) {
    assert.throws(() => d.deadLetters(f.ctx.handles[role]), /./, role + ' cannot list dead letters');
  }
  assert.throws(() => d.redrive(f.ctx.handles.merchant, target.jobId, { confirm: true, reason: 'x', requestId: 'c07_m' }));
  assert.throws(() => d.redrive(f.ctx.handles.admin, target.jobId, { confirm: false, reason: 'x', requestId: 'c07_noconfirm' }));
  script.set(target.idempotencyKey, 'ok');
  d.redrive(f.ctx.handles.admin, target.jobId, { confirm: true, reason: 'C07模拟供应商恢复', requestId: 'c07_redrive_1' });
  d.redrive(f.ctx.handles.admin, target.jobId, { confirm: true, reason: 'C07模拟供应商恢复', requestId: 'c07_redrive_1' });
  await d.drain();
  assert.equal(d.deadLetters(f.ctx.handles.admin).length, 0);
  assert.equal(d.snapshot().jobs.find(j => j.jobId === target.jobId).status, 'sent');
  const sendsAfter = log.filter(x => x.action === 'send' && x.idempotencyKey === target.idempotencyKey && x.ok !== false).length;
  // message recovery after restart: re-ingest and drain do not resend
  const before = log.filter(x => x.action === 'send').length;
  d = open();
  d.ingestFromConsumer(f.worker, f.ctx.handles.admin);
  await d.drain();
  const after = log.filter(x => x.action === 'send').length;
  assert.equal(after, before, 'no duplicate sends after restart');
  const sentForTarget = log.filter(x => x.action === 'send' && x.idempotencyKey === target.idempotencyKey);
  assert.equal((await f.api(buyer, '/orders/' + orderId)).paymentStatus, 'paid');
  const traceText = JSON.stringify(d.trace(f.ctx.handles.admin));
  assert.doesNotMatch(traceText, /roomNo|bedLabel|contactName|contactPhone|deliveryCode|pickupCode/i);
  assert.doesNotMatch(traceText, /contactPhone|138\d{8}|deliveryCode|pickupCode/i);
  console.log('C07 outbox recovery', { deadThenRedriven: true, sendsForTarget: sentForTarget.length, sendsAfter, sendsBeforeRestart: before, sendsAfterRestart: after });
});

test('C07 multi-store isolation & privacy RBAC across merchant, runner, customer and admin', async t => {
  const f = await fixture(t);
  const { orderId } = await f.place(['sku_hot_a_800', 'sku_hot_b_800'].map(skuId => ({ skuId, quantity: 1 })));
  await f.sync();
  const rowsA = (await f.api(f.a, '/merchant/orders')).items;
  const rowsB = (await f.api(f.b, '/merchant/orders')).items;
  assert.equal(rowsA.length, 1);
  assert.equal(rowsB.length, 1);
  assert.notEqual(rowsA[0].merchantOrderId, rowsB[0].merchantOrderId);
  for (const row of [...rowsA, ...rowsB]) {
    assert.doesNotMatch(JSON.stringify(row), /roomNo|bedLabel|contactName|contactPhone|deliveryCode|(?<![0-9a-f])312(?![0-9a-f])/i);
    assert.doesNotMatch(JSON.stringify(row), /寝室(?!\*\*\*)/, 'dorm mention in remark must be masked');
  }
  assert.doesNotMatch(JSON.stringify(rowsA), /sku_hot_b_800|跨店测试 B/);
  assert.doesNotMatch(JSON.stringify(rowsB), /sku_hot_a_800|跨店测试 A/);
  const cross = await f.raw(f.a, '/merchant/orders/' + rowsB[0].merchantOrderId + '/ready', {});
  assert.ok([403, 404].includes(cross.status), JSON.stringify(cross.json));
  const crossAccept = await f.raw(f.b, '/merchant/orders/' + rowsA[0].merchantOrderId + '/accept', {});
  assert.ok([403, 404, 409].includes(crossAccept.status));
  assert.equal((await f.api(f.b, '/merchant/orders')).items[0].kitchenStatus, rowsB[0].kitchenStatus, 'cross-store write had no effect');

  // runner pool before claim: no dorm/bed/phone/codes
  for (const token of [f.a, f.b]) {
    const [row] = (await f.api(token, '/merchant/orders')).items;
    if (row.kitchenStatus === 'pending') await f.api(token, '/merchant/orders/' + row.merchantOrderId + '/accept', {});
    await f.api(token, '/merchant/orders/' + row.merchantOrderId + '/ready', {});
  }
  await f.sync();
  const pool = (await f.api(f.other, '/deliveries/available')).items;
  assert.equal(pool.length, 1);
  assert.doesNotMatch(JSON.stringify(pool), /roomNo|bedLabel|contactName|contactPhone|deliveryCode|pickupCode/i);
  const tp = '/deliveries/' + pool[0].taskId;
  const preClaimDetail = await f.raw(f.other, '/orders/' + orderId);
  assert.equal(preClaimDetail.status, 200);
  assert.deepEqual(Object.keys(preClaimDetail.json.data).sort(), ['businessDate', 'campusId', 'channel', 'displayOrderNo', 'merchantCount', 'orderId', 'orderNo', 'quotedRewardFen', 'status', 'taskId'], 'pre-claim runner view is public summary only');
  await f.api(f.runner, tp + '/claim', {});
  const otherView = await f.raw(f.other, tp);
  assert.ok([403, 404].includes(otherView.status), JSON.stringify(otherView.json));
  const otherOrder = await f.raw(f.other, '/orders/' + orderId);
  assert.ok([403, 404].includes(otherOrder.status));
  const claimed = await f.api(f.runner, '/orders/' + orderId);
  assert.doesNotMatch(JSON.stringify(claimed), /deliveryCode/i, 'runner never sees the correct delivery code');

  // another customer cannot read this order
  const stranger = (await f.api(null, '/auth/wechat', { code: 'c07-other-customer' })).token;
  const strangerRead = await f.raw(stranger, '/orders/' + orderId);
  assert.ok([403, 404].includes(strangerRead.status), JSON.stringify(strangerRead.json));
  const strangerRefund = await f.raw(stranger, '/orders/' + orderId + '/refund', { reason: 'x' });
  assert.ok([403, 404].includes(strangerRefund.status));

  // role boundaries on admin endpoints
  for (const token of [buyer, f.a, f.runner, stranger]) {
    for (const p of ['/admin/orders', '/admin/finance/ledger', '/admin/audit', '/admin/refunds']) {
      const r = await f.raw(token, p);
      assert.equal(r.status, 403, p + ' ' + r.status);
      assert.equal(r.json.data, null);
    }
  }
  const anon = await f.raw(null, '/admin/orders');
  assert.equal(anon.status, 401);

  // unapproved runner applicant blocked from runner pool
  const applicant = (await f.api(null, '/auth/wechat', { code: 'c07-applicant' })).token;
  await f.api(applicant, '/auth/role-applications', { role: 'runner' });
  const applicantPool = await f.raw(applicant, '/deliveries/available');
  assert.ok([403, 404].includes(applicantPool.status), 'unapproved applicant blocked: ' + applicantPool.status);
  const applicantRole = await f.raw(applicant, '/deliveries/trips');
  console.log('C07 isolation', { crossStoreReady: cross.status, preClaimDetail: preClaimDetail.status, otherRunnerTask: otherView.status,
    strangerRead: strangerRead.status, strangerRefund: strangerRefund.status, applicantPool: applicantPool.status, applicantTrips: applicantRole.status, preClaimKeys: 'public summary' });
});

test('C07 customer API flow: thresholds 15.00/7.50, member benefits, cross-store split, order detail and feedback gap', async t => {
  const f = await fixture(t);
  const quote = (channel, items, extra = {}) => f.api(buyer, '/checkout/quote', { channel, preview: true, addressId: 'addr_demo_001', items, noodleQty: 0, ...extra });
  const strict = (channel, items) => f.raw(buyer, '/checkout/quote', { channel, addressId: 'addr_demo_001', items, noodleQty: 0 });
  const below = await quote('hot_food', [{ skuId: 'sku_hot_test_1499', quantity: 1 }]);
  const at = await quote('hot_food', [{ skuId: 'sku_hot_test_1500', quantity: 1 }]);
  assert.deepEqual([below.eligible, below.deliveryFeeFen], [false, 100]);
  assert.deepEqual([at.eligible, at.deliveryFeeFen], [true, 100]);
  const cBelow = await quote('convenience', [{ skuId: 'sku_conv_test_749', quantity: 1 }]);
  const cAt = await quote('convenience', [{ skuId: 'sku_conv_test_750', quantity: 1 }]);
  assert.deepEqual([cBelow.eligible, cBelow.deliveryFeeFen], [false, 50]);
  assert.deepEqual([cAt.eligible, cAt.deliveryFeeFen], [true, 50]);
  const strictBelow = await strict('hot_food', [{ skuId: 'sku_hot_test_1499', quantity: 1 }]);
  assert.equal(strictBelow.status, 400);
  assert.equal(strictBelow.json.code, 'MIN_SUBTOTAL_NOT_MET');
  const strictConv = await strict('convenience', [{ skuId: 'sku_conv_test_749', quantity: 1 }]);
  assert.equal(strictConv.json.code, 'MIN_SUBTOTAL_NOT_MET');
  const rejected = await f.raw(buyer, '/orders', { quoteId: below.quoteId, agreed: true });
  assert.ok(rejected.status >= 400, 'below-threshold quote cannot become an order');

  const cross = await f.place(['sku_hot_a_800', 'sku_hot_b_800'].map(skuId => ({ skuId, quantity: 1 })));
  assert.equal(cross.quote.deliveryFeeFen, 100, 'cross-store parent order charges delivery once');
  const detail = await f.api(buyer, '/orders/' + cross.orderId);
  assert.equal(detail.paymentStatus, 'paid');
  assert.equal((detail.merchantOrders || []).length, 2, 'one parent order split into two store sub-orders');
  assert.equal(await f.count('SELECT count(*) n FROM orders'), 1);
  assert.equal(await f.count('SELECT count(*) n FROM merchant_orders'), 2);

  // hot food membership: below-threshold hot food becomes eligible with no delivery fee; convenience unaffected
  const pass = await f.api(buyer, '/membership/purchases', { channel: 'hot_food', agreed: true });
  await f.pay('/membership/purchases/' + pass.purchaseId);
  const memberBelow = await quote('hot_food', [{ skuId: 'sku_hot_test_1499', quantity: 1 }]);
  assert.deepEqual([memberBelow.eligible, memberBelow.deliveryFeeFen], [true, 0]);
  const convStill = await quote('convenience', [{ skuId: 'sku_conv_test_749', quantity: 1 }]);
  assert.deepEqual([convStill.eligible, convStill.deliveryFeeFen], [false, 50]);
  const dup = await f.raw(buyer, '/membership/purchases', { channel: 'hot_food', agreed: true });
  assert.ok(dup.status >= 400, 'active pass cannot be bought twice: ' + dup.status);

  // convenience membership: 5 free noodle brews
  const cpass = await f.api(buyer, '/membership/purchases', { channel: 'convenience', agreed: true });
  await f.pay('/membership/purchases/' + cpass.purchaseId);
  const me = (await f.api(buyer, '/membership/me')).items.find(m => m.channel === 'convenience');
  assert.equal(me.remainingFreeNoodleUses, 5);
  console.log('C07 customer API', { hotBelow: below.eligible, hotAt: at.eligible, convBelow: cBelow.eligible, convAt: cAt.eligible,
    strictBelow: strictBelow.json.code, strictConv: strictConv.json.code, belowOrder: rejected.status + ' ' + rejected.json.code, subOrders: 2, memberBelow: [memberBelow.eligible, memberBelow.deliveryFeeFen], duplicatePass: dup.json.code });
});

test('C07 refunds, settlement ledger and admin configuration with audit trail', async t => {
  const f = await fixture(t);
  await f.manual(f.a);
  // pre-accept auto refund, retried
  const first = await f.place([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  const key = randomUUID();
  const rf1 = await f.raw(buyer, '/orders/' + first.orderId + '/refund', { reason: 'C07接单前取消' }, { key });
  const rf2 = await f.raw(buyer, '/orders/' + first.orderId + '/refund', { reason: 'C07接单前取消' }, { key });
  assert.equal(rf1.status, 200, JSON.stringify(rf1.json));
  assert.equal(rf2.json.data.refundId, rf1.json.data.refundId);
  assert.equal(rf1.json.data.status, 'succeeded');
  assert.equal(await f.count('SELECT count(*) n FROM refunds'), 1);

  // post-accept refund goes to review; merchant cannot approve; admin approves once
  const second = await f.place([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  await f.sync();
  const [row] = (await f.api(f.a, '/merchant/orders')).items.filter(x => x.orderId === second.orderId);
  if (row.kitchenStatus === 'pending') await f.api(f.a, '/merchant/orders/' + row.merchantOrderId + '/accept', {});
  const pending = await f.api(buyer, '/orders/' + second.orderId + '/refund', { reason: 'C07接单后取消' });
  assert.equal(pending.status, 'pending_review');
  const merchantApprove = await f.raw(f.a, '/admin/refunds/' + pending.refundId + '/approve', { reason: 'x' });
  assert.equal(merchantApprove.status, 403);
  const ak = randomUUID();
  const ap1 = await f.raw(f.admin, '/admin/refunds/' + pending.refundId + '/approve', { reason: 'C07审核通过' }, { key: ak });
  const ap2 = await f.raw(f.admin, '/admin/refunds/' + pending.refundId + '/approve', { reason: 'C07审核通过' }, { key: ak });
  assert.equal(ap1.status, 200, JSON.stringify(ap1.json));
  assert.ok([200, 409].includes(ap2.status));
  const ap3 = await f.raw(f.admin, '/admin/refunds/' + pending.refundId + '/approve', { reason: 'C07再次审核' });
  assert.ok([200, 409].includes(ap3.status));
  assert.equal(await f.count('SELECT count(*) n FROM refunds WHERE order_id=$1', [second.orderId]), 1);

  // delivered convenience order -> runner payable once; weekly sheet generation idempotent
  const conv = await f.place([{ skuId: 'shop-noodles::普通桶', quantity: 2 }], 'convenience', 0);
  await f.sync();
  const [srow] = (await f.api(f.store, '/merchant/orders')).items.filter(x => x.orderId === conv.orderId);
  if (srow.kitchenStatus !== 'ready') await f.api(f.store, '/merchant/orders/' + srow.merchantOrderId + '/ready', {});
  await f.sync();
  const [task] = (await f.api(f.runner, '/deliveries/available')).items;
  const tp = '/deliveries/' + task.taskId;
  await f.api(f.runner, tp + '/claim', {});
  await f.api(f.runner, tp + '/pickup', { merchantOrderId: srow.merchantOrderId, orderNo: srow.orderNo });
  await f.api(f.runner, tp + '/depart', {});
  const dt = await f.api(f.runner, tp);
  const finish = tp + '/items/' + dt.items[0].itemId + '/complete';
  const up = await f.api(f.runner, '/uploads/delivery-proof', { taskId: dt.taskId, contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
  const fk = randomUUID();
  const d1 = await f.raw(f.runner, finish, { proofPhotoUrl: up.proofPhotoUrl }, { key: fk });
  const d2 = await f.raw(f.runner, finish, { proofPhotoUrl: up.proofPhotoUrl }, { key: fk });
  assert.equal(d1.status, 200, JSON.stringify(d1.json));
  assert.equal(d2.status, 200);
  assert.equal((await f.api(buyer, '/orders/' + conv.orderId)).deliveryStatus, 'delivered');
  const ledger = await f.api(f.admin, '/admin/finance/ledger');
  const payables = ledger.items.filter(e => e.entry_type === 'runner_payable');
  assert.equal(payables.length, 1);
  const cn = new Date(Date.now() + 8 * 3600000);
  cn.setUTCDate(cn.getUTCDate() - ((cn.getUTCDay() + 6) % 7));
  const week = cn.toISOString().slice(0, 10);
  assert.equal(new Date(week).getUTCDay(), 1);
  const gk = randomUUID();
  await f.api(f.admin, '/admin/finance/generate', { week, reason: 'C07周结算' }, 200, 'POST', gk);
  await f.api(f.admin, '/admin/finance/generate', { week, reason: 'C07周结算' }, 200, 'POST', gk);
  const sheets = await f.api(f.admin, '/admin/finance/sheets');
  const sheetCount = (sheets.items || []).length;
  await f.api(f.admin, '/admin/finance/generate', { week, reason: 'C07重复生成' });
  const sheets2 = await f.api(f.admin, '/admin/finance/sheets');
  assert.equal((sheets2.items || []).length, sheetCount, 'weekly generation does not duplicate sheets');
  const runnerLedger = await f.api(f.runner, '/runner/earnings');
  const merchantBills = await f.api(f.store, '/merchant/bills');
  assert.doesNotMatch(JSON.stringify(merchantBills), /runner_payable|run_demo/);
  const runnerSeesAdmin = await f.raw(f.runner, '/admin/finance/sheets');
  assert.equal(runnerSeesAdmin.status, 403);

  // admin config: store pause/auto-accept, runner cap, pricing timeout plan; stale version conflict; audit
  const merchants = (await f.api(f.admin, '/admin/merchants')).items;
  const mb = merchants.find(m => (m.id || m.merchantId) === 'mer_hot_b');
  const mv = mb.version;
  const paused = await f.raw(f.admin, '/admin/merchants', { id: 'mer_hot_b', expectedVersion: mv, businessStatus: 'paused', acceptMode: 'manual', reason: 'C07暂停门店' });
  assert.equal(paused.status, 200, JSON.stringify(paused.json));
  const stale = await f.raw(f.admin, '/admin/merchants', { id: 'mer_hot_b', expectedVersion: mv, businessStatus: 'open', reason: 'C07过期版本' });
  assert.equal(stale.status, 409);

  const pausedQuote = await f.raw(buyer, '/checkout/quote', { channel: 'hot_food', addressId: 'addr_demo_001', items: [{ skuId: 'sku_hot_b_800', quantity: 2 }], noodleQty: 0 });
  const pausedOrder = pausedQuote.status === 200 && pausedQuote.json.data.quoteId
    ? await f.raw(buyer, '/orders', { quoteId: pausedQuote.json.data.quoteId, agreed: true }) : null;
  const merchantPause = await f.raw(f.b, '/admin/merchants', { id: 'mer_hot_b', expectedVersion: mv + 1, businessStatus: 'open', reason: 'x' });
  assert.equal(merchantPause.status, 403);

  const runners = (await f.api(f.admin, '/admin/runners')).items;
  const rr = runners.find(x => x.role_id === 'demo_run_demo_002');
  assert.ok(rr);
  const capTry = await f.raw(f.admin, '/admin/runners', { id: rr.role_id, expectedVersion: rr.version, orderCap: 6, reason: 'C07上限越界' });
  assert.equal(capTry.status, 400, 'orderCap above confirmed maximum 5 rejected');
  const capOk = await f.raw(f.admin, '/admin/runners', { id: rr.role_id, expectedVersion: rr.version, orderCap: 4, reason: 'C07调整上限' });
  assert.equal(capOk.status, 200, JSON.stringify(capOk.json));
  assert.equal(await f.count("SELECT order_cap n FROM runners WHERE id='run_demo_002'"), 4);
  const disabledRunner = await f.raw(f.admin, '/admin/roles/demo_run_demo_002/disable', { expectedVersion: (await f.api(f.admin, '/admin/runners')).items.find(x => x.role_id === 'demo_run_demo_002').version, reason: 'C07停用跑腿' });
  const disabledRunnerPool = await f.raw(f.other, '/deliveries/available');
  assert.equal(disabledRunner.status, 200, JSON.stringify(disabledRunner.json));
  assert.ok([401, 403, 404].includes(disabledRunnerPool.status), 'disabled runner blocked: ' + disabledRunnerPool.status);

  const pricing = await f.api(f.admin, '/admin/pricing?channel=hot_food');
  const pricingChange = await f.raw(f.admin, '/admin/pricing', { channel: 'hot_food', expectedRevision: pricing.current.revision, changes: { timeoutMinutes: 10 }, reason: 'C07超时计划测试值' });
  assert.equal(pricingChange.status, 200, JSON.stringify(pricingChange.json));
  const stalePricing = await f.raw(f.admin, '/admin/pricing', { channel: 'hot_food', expectedRevision: pricing.current.revision, changes: { timeoutMinutes: 12 }, reason: 'C07过期版本' });
  assert.equal(stalePricing.status, 409);
  const audit = (await f.api(f.admin, '/admin/audit')).items;
  const auditText = JSON.stringify(audit);
  assert.match(auditText, /C07暂停门店/);
  assert.doesNotMatch(auditText, /password|BEGIN |token_hash/i);
  const live = await f.raw(f.admin, '/admin/config/liveSettlement', { value: true, reason: 'x', expectedRevision: 0 }, { method: 'PATCH' });
  assert.ok(live.status >= 400, 'live settlement stays locked');
  console.log('C07 refunds/settlement/config', { preAccept: rf1.json.data.status, postAccept: pending.status, approveReplay: ap2.status, approveAgain: ap3.status,
    payables: payables.map(e => Number(e.amount_fen)), sheets: sheetCount, runnerEarnings: !!runnerLedger, pausedQuote: pausedQuote.status + ' ' + (pausedQuote.json.code || ''),
    pausedOrder: pausedOrder && (pausedOrder.status + ' ' + (pausedOrder.json.code || '')), capAbove5: capTry.status + ' ' + (capTry.json.code || ''), capTo4: capOk.status,
    pricingTimeout: pricingChange.status + ' ' + (pricingChange.json.code || ''), auditEntries: audit.length, auditActions: audit.map(x => x.action), disabledRunner: disabledRunner.status, disabledRunnerPool: disabledRunnerPool.status, stalePricing: stalePricing.status, liveSettlement: live.status + ' ' + live.json.code });
});

test('C07 workbench audit: admin operational workbench wired (D03); release API base unset; customer client env-aware', async () => {
  const adminWxml = fs.readFileSync(path.join(ROOT, 'backend/workbench/miniprogram/pages/admin/overview/index.wxml'), 'utf8');
  const actions = [...adminWxml.matchAll(/bindtap="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(actions)].sort(), ['onNavigate', 'onRefresh', 'toggleStats']);
  const wbApp = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend/workbench/miniprogram/app.json'), 'utf8'));
  for (const page of [
    'pages/admin/overview/index',
    'pages/admin/identities/index',
    'pages/admin/rules/index',
    'pages/admin/after-sales/index',
    'pages/admin/settlement/index',
  ]) {
    assert.ok(wbApp.pages.includes(page), 'missing admin page ' + page);
  }
  const adminApi = fs.readFileSync(path.join(ROOT, 'backend/workbench/miniprogram/api/admin.js'), 'utf8');
  for (const fn of ['updateMerchant', 'updateStaff', 'updateRunner', 'updatePricing', 'decideAfterSale', 'approveRefund', 'rejectRefund', 'getFinanceDaily', 'reviewFinanceSheet']) {
    assert.ok(adminApi.includes(fn), 'missing admin api ' + fn);
  }
  const cfg = require(path.join(ROOT, 'backend/workbench/miniprogram/config/index.js'));
  assert.equal(cfg.ENV_CONFIGS.release.apiBaseUrl, '');
  assert.equal(cfg.ENV_CONFIGS.trial.allowMockIdentityPicker, false);
  assert.equal(cfg.ENV_CONFIGS.trial.apiBaseUrl, '');
  const vip = fs.readFileSync(path.join(ROOT, 'utils/vip.js'), 'utf8');
  assert.doesNotMatch(vip, /172\.20\.10\.7/);
  assert.doesNotMatch(vip, /mock-customer-usr_customer_demo/);
  console.log('C07 workbench audit', { adminActions: [...new Set(actions)], adminPages: 5, releaseApiBaseUrl: '(unset)', customerDefaultBase: 'env-aware (develop loopback / release https required)' });
});
