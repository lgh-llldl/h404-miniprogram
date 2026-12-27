const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const auth = require('../miniprogram/api/auth');
const manager = require('../miniprogram/session/manager');
const guard = require('../miniprogram/session/guard');
const store = require('../miniprogram/session/session');
const passwords = require('../../db/workbench_password');

// 本地模拟测试账号（仅用于本地模拟 / 隔离测试，不是生产凭证）。
const DEMO = {
  merchant: { username: 'merchant', password: 'H404-Merchant-2026', role: 'merchant', actorId: 'mer_hot_a' },
  runner: { username: 'runner', password: 'H404-Runner-2026', role: 'runner', actorId: 'run_demo_001' },
  admin: { username: 'admin', password: 'H404-Admin-2026', role: 'admin', actorId: 'adm_demo' }
};

let storage, routes, app, env, server, origin, requests;

beforeEach(async () => {
  storage = new Map();
  routes = [];
  requests = [];
  app = { globalData: {} };
  env = 'develop';
  delete process.env.H404_DB_MODE;
  process.env.H404_MOCK_HOST = '127.0.0.1';
  const { start } = require(path.resolve(process.env.H404_MOCK_SERVER || path.join(__dirname, '../../mock/server.js')));
  server = await start(0);
  origin = 'http://127.0.0.1:' + server.address().port;
  global.getApp = () => app;
  installWx();
});

afterEach(async () => {
  manager.clearLocalSession();
  delete global.wx;
  delete global.getApp;
  if (server) await new Promise(resolve => server.close(resolve));
  server = null;
});

function installWx() {
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: env } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    reLaunch: ({ url }) => routes.push(url),
    request: ({ url, method, header, data, timeout, success, fail }) => {
      const target = new URL(url);
      requests.push({ method, path: target.pathname, body: data });
      fetch(origin + target.pathname + target.search, {
        method, headers: header,
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(timeout)
      }).then(async res => ({ statusCode: res.status, data: await res.json() })).then(success, fail);
    }
  };
}

function loadEntry(options) {
  global.Page = definition => { global.pageDefinition = definition; };
  const file = require.resolve('../miniprogram/pages/entry/index');
  delete require.cache[file];
  require(file);
  const page = global.pageDefinition;
  delete global.Page;
  delete global.pageDefinition;
  page.setData = update => Object.assign(page.data, update);
  page.onLoad(options || {});
  return page;
}

async function until(done) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('page did not settle');
}

async function loginWithPassword(account) {
  const page = loadEntry();
  page.onShow();
  page.onInputUsername({ detail: { value: account.username } });
  page.onInputPassword({ detail: { value: account.password } });
  page.onPasswordLogin();
  await until(() => !page.data.passwordSubmitting && routes.length > 0);
  return page;
}

test('password login succeeds for merchant, runner and admin and persists a 30-day remembered session', async () => {
  for (const account of Object.values(DEMO)) {
    routes = [];
    manager.clearLocalSession();
    const page = await loginWithPassword(account);
    assert.equal(routes.at(-1), guard.ROLE_ROUTES[account.role], page.data.noticeText);
    const saved = storage.get(store.SESSION_STORAGE_KEY);
    assert.ok(saved, 'session persisted with wx.setStorageSync');
    assert.equal(saved.role, account.role);
    assert.equal(saved.actorId, account.actorId);
    assert.equal(saved.username, account.username);
    assert.ok(saved.displayName);
    assert.ok(saved.token);
    assert.equal(saved.expirySource, 'server_session_expires_at');
    const days = (saved.expiresAt - saved.createdAt) / 86400000;
    assert.ok(days > 29.9 && days < 30.1, 'remembered session lasts 30 days, got ' + days);
    assert.equal(JSON.stringify([...storage.values()]).includes(account.password), false, 'password is never stored');
    assert.equal(page.data.password, '', 'password field cleared after login');
  }
});

test('wrong username or wrong password is rejected with 401 and creates no session', async () => {
  for (const attempt of [
    { username: 'nobody', password: 'H404-Admin-2026' },
    { username: 'admin', password: 'wrong-password' },
    { username: 'merchant', password: 'H404-Runner-2026' }
  ]) {
    routes = [];
    const page = loadEntry();
    page.onInputUsername({ detail: { value: attempt.username } });
    page.onInputPassword({ detail: { value: attempt.password } });
    page.onPasswordLogin();
    await until(() => !page.data.passwordSubmitting && page.data.noticeText);
    assert.equal(page.data.noticeType, 'error');
    assert.match(page.data.noticeText, /账号名称或密码错误/);
    assert.equal(store.getSession(), null);
    assert.deepEqual(routes, []);
  }
  const res = await fetch(origin + '/api/v1/auth/workbench/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'wrong-password' })
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(JSON.stringify(body).includes('wrong-password'), false, 'password is not echoed');
  const missing = await fetch(origin + '/api/v1/auth/workbench/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin' })
  });
  assert.equal(missing.status, 400);
});

test('login form validates empty account name and password before any request', async () => {
  const page = loadEntry();
  page.onPasswordLogin();
  assert.match(page.data.noticeText, /请输入账号名称/);
  page.onInputUsername({ detail: { value: 'admin' } });
  page.onPasswordLogin();
  assert.match(page.data.noticeText, /请输入密码/);
  assert.equal(requests.length, 0);
  assert.equal(page.data.passwordVisible, false);
  page.onTogglePassword();
  assert.equal(page.data.passwordVisible, true);
});

test('reopening the workbench with a persisted session auto-enters the role workspace without logging in again', async () => {
  for (const account of Object.values(DEMO)) {
    routes = [];
    manager.clearLocalSession();
    await loginWithPassword(account);
    // 模拟关闭后重新打开小程序：内存态丢失，只剩本地存储。
    routes = [];
    requests = [];
    delete global.wx;
    installWx();
    const reopened = loadEntry();
    reopened.onShow();
    await until(() => routes.length > 0 || reopened.data.noticeType === 'warn');
    assert.deepEqual(routes, [guard.ROLE_ROUTES[account.role]], reopened.data.noticeText);
    assert.ok(requests.some(r => r.path === '/api/v1/auth/me'), 'saved session is validated with the server');
    assert.equal(requests.some(r => r.path === '/api/v1/auth/workbench/login'), false, 'no password re-entry');
  }
});

test('logout clears the persisted session and returns to the login page', async () => {
  await loginWithPassword(DEMO.runner);
  assert.ok(store.getSession());
  await manager.logout();
  assert.equal(store.getSession(), null);
  assert.equal(storage.has(store.SESSION_STORAGE_KEY), false);
  routes = [];
  const page = loadEntry({ reason: 'logged_out' });
  page.onShow();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(routes, []);
  assert.match(page.data.noticeText, /已退出登录/);
});

test('expired or revoked saved session falls back to the login page', async () => {
  await loginWithPassword(DEMO.admin);
  const saved = storage.get(store.SESSION_STORAGE_KEY);
  storage.set(store.SESSION_STORAGE_KEY, { ...saved, createdAt: Date.now() - 2000, expiresAt: Date.now() - 1000 });
  routes = [];
  let page = loadEntry();
  page.onShow();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(routes, []);
  assert.equal(store.getSession(), null);
  assert.match(page.data.noticeText, /过期/);

  // 服务端判定会话无效（撤销）：/auth/me 返回 401，清除本地会话并停留在登录页。
  storage.set(store.SESSION_STORAGE_KEY, saved);
  const realRequest = wx.request;
  wx.request = options => {
    if (options.url.endsWith('/auth/me')) {
      return options.success({ statusCode: 401, data: { code: 'UNAUTHORIZED', message: '凭证无效' } });
    }
    return realRequest(options);
  };
  routes = [];
  page = loadEntry();
  page.onShow();
  await until(() => page.data.noticeType === 'warn' || routes.length > 0);
  assert.deepEqual(routes, []);
  assert.equal(store.getSession(), null);
  assert.match(page.data.noticeText, /失效|撤销/);
});

test('demo passwords are stored only as salted scrypt hashes', () => {
  const source = require('node:fs').readFileSync(path.join(__dirname, '../../db/workbench_password.js'), 'utf8');
  assert.match(source, /scryptSync/);
  assert.match(source, /timingSafeEqual/);
  const listed = passwords.listDemoAccounts();
  for (const role of ['merchant', 'runner', 'admin']) {
    assert.ok(listed.some(a => a.username === DEMO[role].username && a.role === role));
  }
  assert.equal(passwords.verifyCredentials('ADMIN', DEMO.admin.password).role, 'admin');
  assert.equal(passwords.verifyCredentials('admin', 'nope'), null);
});
