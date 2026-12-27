const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../miniprogram/api/auth');
const cache = require('../miniprogram/session/cache');
const guard = require('../miniprogram/session/guard');
const manager = require('../miniprogram/session/manager');
const store = require('../miniprogram/session/session');

let storage, routes, app, env;
beforeEach(() => {
  storage = new Map();
  routes = [];
  app = { globalData: {} };
  env = 'develop';
  global.getApp = () => app;
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: env } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    reLaunch: ({ url }) => routes.push(url)
  };
});
afterEach(() => {
  manager.clearLocalSession();
  delete global.wx;
  delete global.getApp;
});

function signIn(role, actorId, options, extra) {
  const identity = { role, actorId };
  return manager.establishSession({ ...identity, token: actorId, mock: true, ...extra }, identity, options).session;
}

function loadPage(path) {
  global.Page = definition => { global.pageDefinition = definition; };
  const file = require.resolve('../miniprogram/pages/' + path + '/index');
  delete require.cache[file];
  require(file);
  const page = global.pageDefinition;
  delete global.Page;
  delete global.pageDefinition;
  page.setData = update => Object.assign(page.data, update);
  page.onLoad();
  return page;
}

test('role comes from response and invalid or disabled responses create no session', () => {
  const current = signIn('runner', 'adm_prefix_is_irrelevant');
  assert.equal(current.role, 'runner');
  assert.equal(guard.ensurePageAccess('admin').allowed, false);
  assert.deepEqual(routes, [guard.ROLE_ROUTES.runner]);
  manager.clearLocalSession();
  assert.throws(() => signIn('merchant', 'mer_hot_a', {}, { role: 'admin' }), { code: 'ROLE_MISMATCH' });
  assert.throws(() => signIn('customer', 'usr_customer_demo'), { code: 'INVALID_ROLE' });
  assert.throws(() => signIn('merchant', 'mer_hot_a', {}, { active: false }), { code: 'ACCOUNT_DISABLED' });
  assert.equal(store.getSession(), null);
});

test('trial and release suppress the picker and reject direct login submission', async () => {
  for (const version of ['trial', 'release', 'unknown']) {
    env = 'develop';
    signIn('admin', 'adm_demo');
    env = version;
    wx.request = () => assert.fail('test login reached the network');
    const page = loadPage('entry');
    page.onShow();
    page.submitIdentity({ role: 'admin', actorId: 'adm_demo' });
    assert.equal(page.data.isDev, false);
    assert.deepEqual(page.data.identities, []);
    assert.equal(page.data.submitting, false);
    assert.equal(store.getSession(), null);
    assert.deepEqual(routes, []);
    await assert.rejects(auth.workbenchLogin({ role: 'admin', actorId: 'adm_demo' }), { code: 'TEST_LOGIN_DISABLED' });
  }
});

test('account switch, expiry and logout clear credentials and business cache', async () => {
  const a = signIn('merchant', 'mer_hot_a');
  cache.saveBusinessCache(a, { orders: ['old-shop'] });
  const now = Date.now();
  const b = signIn('merchant', 'mer_hot_b', { now }, { sessionExpiresAt: new Date(now + 1000).toISOString() });
  assert.equal(cache.getBusinessCache(a), null);
  assert.equal(b.merchantId, 'mer_hot_b');
  cache.saveBusinessCache(b, { orders: ['other-shop'] });
  assert.equal(guard.ensurePageAccess('merchant', wx, b.expiresAt).reason, 'SESSION_EXPIRED');
  assert.equal(store.getSession(), null);
  assert.equal(cache.getBusinessCache(b), null);
  assert.equal(app.globalData.token, '');
  assert.match(routes.at(-1), /reason=expired/);

  const c = signIn('merchant', 'mer_hot_a');
  cache.saveBusinessCache(c, { orders: ['old-shop'] });
  wx.request = request => request.success({ statusCode: 404, data: { code: 'NOT_FOUND' } });
  const logout = await manager.logout();
  assert.equal(logout.serverLogout.supported, false);
  assert.equal(storage.size, 0);
  assert.equal(app.globalData.session, null);
});

test('an idle session expires and returns to entry', async () => {
  signIn('admin', 'adm_demo', { fallbackTtlMs: 10 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(store.getSession(), null);
  assert.match(routes.at(-1), /reason=expired/);
});

test('a previous dashboard response cannot repopulate data or invalidate a new session', async () => {
  const pending = [];
  wx.request = request => pending.push(request);
  signIn('merchant', 'mer_hot_a');
  const page = loadPage('merchant/home');
  const loaded = page.loadData(false);
  signIn('merchant', 'mer_hot_b');
  pending.shift().success({ statusCode: 401, data: { code: 'UNAUTHORIZED' } });
  pending.shift().success({ statusCode: 200, data: { code: 'OK', data: { items: ['old-shop'] } } });
  await loaded;
  assert.deepEqual(page.data.orders, []);
  assert.equal(store.getSession().actorId, 'mer_hot_b');

  const recent = page.loadData(false);
  page.onLogout();
  assert.equal(store.getSession(), null);
  assert.equal(page.data.actorId, '');
  pending.shift().success({ statusCode: 200, data: { code: 'OK', data: { merchantId: 'mer_hot_b' } } });
  pending.shift().success({ statusCode: 200, data: { code: 'OK', data: { items: [{ orderId: 'late' }] } } });
  pending.shift().success({ statusCode: 404, data: { code: 'NOT_FOUND' } });
  await recent;
  assert.deepEqual(page.data.orders, []);
  assert.deepEqual(routes, [guard.ENTRY_ROUTE]);
});

test('a late accept-mode failure cannot log out the replacement account', async () => {
  let pending;
  wx.request = request => { pending = request; };
  signIn('merchant', 'mer_hot_a');
  const page = loadPage('merchant/home');
  page.changeAcceptMode('manual');
  signIn('merchant', 'mer_hot_b');
  pending.success({ statusCode: 403, data: { code: 'FORBIDDEN' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getSession().actorId, 'mer_hot_b');
  assert.deepEqual(routes, []);
});
