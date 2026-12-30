const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const config = require('../miniprogram/config/index');
const manager = require('../miniprogram/session/manager');
const guard = require('../miniprogram/session/guard');
const store = require('../miniprogram/session/session');
const passwords = require('../../db/workbench_password');

// 本地模拟测试账号（仅用于本地模拟 / 隔离测试，不是生产凭证）。
const DEMO = {
  merchant: { username: 'merchant', password: '11', role: 'merchant', actorId: 'mer_hot_a' },
  runner: { username: 'runner', password: '11', role: 'runner', actorId: 'run_demo_001' },
  admin: { username: 'admin', password: '11', role: 'admin', actorId: 'adm_demo' }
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
  assert.equal(page.data.demoLogin, true);
  const { role, actorId } = account;
  page.chooseRole({ currentTarget: { dataset: { role, actorId } } });
  assert.equal(page.data.loginRole, role);
  assert.equal(page.data.username, '');
  page.onInputPassword({ detail: { value: account.password } });
  page.onPasswordLogin();
  await until(() => !page.data.passwordSubmitting);
  return page;
}

test('every demo identity signs in with just the same password and gets its own 30-day session', async () => {
  const accounts = passwords.listDemoAccounts();
  assert.deepEqual(loadEntry().data.choices.map(c => c.actorId).sort(), accounts.map(a => a.actorId).sort());
  for (const account of accounts) {
    routes = [];
    manager.clearLocalSession();
    const page = await loginWithPassword({ ...account, password: '11' });
    assert.deepEqual(requests.at(-1), {
      method: 'POST', path: '/api/v1/auth/workbench/login', body: { username: account.username, password: '11' }
    });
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
    const stored = [...storage.values()];
    assert.equal(stored.some(v => v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, 'password')), false, 'password is never stored');
    assert.equal(JSON.stringify(stored).includes('"password"'), false, 'stored session has no password field');
    assert.equal(page.data.password, '', 'password field cleared after login');
  }
});

test('wrong demo password is rejected by the server without a session or fallback', async () => {
  for (const account of Object.values(DEMO)) {
    const count = requests.length;
    const page = await loginWithPassword({ ...account, password: '12' });
    assert.equal(requests.length, count + 1);
    assert.equal(page.data.noticeType, 'error');
    assert.match(page.data.noticeText, /^密码错误/);
    assert.equal(page.data.password, '');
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

test('demo requires a valid selection and a nonempty password before any request', () => {
  const page = loadEntry();
  page.chooseRole({ currentTarget: { dataset: { role: 'merchant', actorId: 'adm_demo' } } });
  page.onPasswordLogin();
  assert.equal(page.data.loginRole, '');
  page.chooseRole({ currentTarget: { dataset: { role: 'admin' } } });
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
  assert.equal(/password\s*:/.test(source), false, 'demo passwords are not stored as plaintext fields');
  assert.match(source, /salt:/);
  assert.match(source, /hash:/);
  const listed = passwords.listDemoAccounts();
  for (const role of ['merchant', 'runner', 'admin']) {
    assert.ok(listed.some(a => a.username === DEMO[role].username && a.role === role));
  }
  assert.equal(passwords.verifyCredentials('ADMIN', DEMO.admin.password).role, 'admin');
  assert.equal(passwords.verifyCredentials('admin', 'nope'), null);
});

test('demo hides the account field and changes the title while retaining the independent login form', () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '../miniprogram');
  const wxml = fs.readFileSync(path.join(root, 'pages/entry/index.wxml'), 'utf8');
  assert.ok(wxml.includes("{{demoLogin ? '密码登录' : '账号登录'}}"));
  assert.match(wxml, /<view wx:if="{{!demoLogin}}" class="field">[^]*?bindinput="onInputUsername"\s*confirm-type="next"\s*\/>\s*<\/view>/);
  for (const kept of ['账号登录', '账号名称', '密码', 'onTogglePassword', 'bindtap="onPasswordLogin"', 'noticeText']) {
    assert.ok(wxml.includes(kept), 'login form keeps ' + kept);
  }
  for (const removed of [
    '选择 Mock 身份登录', 'onIdentityLogin', '手动验证身份', 'onManualLogin', 'identity-item',
    '输入账号名称和密码登录。登录一次后', '登录状态保存在本机，密码不会保存', '本地模拟测试账号',
    'roleText=', 'envText=', 'entry-foot', '仅进入服务端返回角色对应的首页', '仅支持账号密码登录'
  ]) {
    assert.equal(wxml.includes(removed), false, 'entry homepage must not render: ' + removed);
  }
  const header = fs.readFileSync(path.join(root, 'components/brand-header/index.wxml'), 'utf8');
  assert.match(header, /brand-header__meta/);
});

test('workbench pages drop the circled developer copy while keeping logout and runner claim actions', () => {
  const fs = require('node:fs');
  const root = path.join(__dirname, '../miniprogram');
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  for (const page of ['pages/merchant/home/index.wxml', 'pages/runner/pool/index.wxml', 'pages/admin/overview/index.wxml']) {
    const wxml = read(page);
    assert.equal(/roleText=|envText=/.test(wxml), false, page + ' header metadata row removed');
    assert.match(wxml, /<session-bar[\s\S]*bind:action="onLogout"/, page + ' keeps logout');
  }
  const bar = read('components/session-bar/index.wxml');
  for (const removed of ['Mock 身份', '本地会话有效期至', 'expiryNote', 'actorId']) {
    assert.equal(bar.includes(removed), false, 'session bar must not render: ' + removed);
  }
  assert.match(bar, /bindtap="onAction">\{\{actionText\}\}/);
  const merchant = read('pages/merchant/home/index.wxml');
  for (const removed of ['最近刷新', '接单模式仅影响新单']) assert.equal(merchant.includes(removed), false, removed);
  assert.match(merchant, /businessStatusNote === '暂停接单，已接订单请继续处理'/);
  for (const kept of ['onSelectAcceptMode', '自动接单', '手动接单', '待接 {{summary.pending}}']) assert.ok(merchant.includes(kept), kept);
  const runner = read('pages/runner/pool/index.wxml');
  assert.equal(runner.includes('同类每趟最多 5 单'), false);
  assert.match(runner, /bindtap="onClaim">新建行程 · 领取 \{\{selected\.length\}\} 单/);
  const admin = read('pages/admin/overview/index.wxml');
  assert.equal(admin.includes('实值来自'), false);
  assert.equal(/hint="/.test(admin), false, 'metric card developer hints removed');
  for (const label of ['已支付订单', '待接单订单', '配送中订单', '待处理售后', '待审核退款', '待处理异常', '营业中商家', '启用跑腿员']) {
    assert.ok(admin.includes('label="' + label + '"'), label);
  }
});

test('demo password login routes merchant, runner and admin to their own workspace', async () => {
  const expected = {
    merchant: '/pages/merchant/home/index',
    runner: '/pages/runner/pool/index',
    admin: '/pages/admin/overview/index'
  };
  for (const [role, route] of Object.entries(expected)) {
    routes = [];
    manager.clearLocalSession();
    const page = await loginWithPassword(DEMO[role]);
    assert.deepEqual(routes, [route], role + ': ' + page.data.noticeText);
    assert.equal(store.getSession().role, role);
  }
});

test('role cards cancel cleanly and reject a valid account for the wrong workspace', async () => {
  storage.set(config.STORAGE_KEY_API_BASE, 'https://staff.example.test/api/v1');
  const p=loadEntry();
  assert.equal(p.data.demoLogin, false);
  const choose=role=>p.chooseRole({currentTarget:{dataset:{role}}});
  choose('runner');
  choose('admin');
  assert.equal(p.data.loginRole,'runner');
  p.onInputPassword({detail:{value:'discard'}});
  p.closeLogin();
  assert.equal(p.data.password,'');
  assert.equal(requests.length,0);
  choose('admin');
  p.onInputUsername({detail:{value:DEMO.runner.username}});
  p.onInputPassword({detail:{value:DEMO.runner.password}});
  p.onPasswordLogin(); p.onPasswordLogin();
  await until(()=>!p.data.passwordSubmitting);
  assert.match(p.data.noticeText,/身份不匹配/);
  assert.equal(store.getSession(),null);
  assert.equal(routes.length,0);
});

test('trial, release, unknown environments and non-loopback overrides require account names', () => {
  for (env of ['trial', 'release', 'unknown', 'develop']) {
    storage.set(config.STORAGE_KEY_API_BASE, env === 'develop'
      ? 'http://127.0.0.1.example.test/api/v1' : config.MOCK_API_BASE_URL);
    const page = loadEntry();
    assert.equal(page.data.demoLogin, false);
    assert.deepEqual(page.data.choices.map(c => c.role), ['merchant', 'runner', 'admin']);
    page.chooseRole({ currentTarget: { dataset: { role: 'admin' } } });
    page.onInputPassword({ detail: { value: '11' } });
    page.onPasswordLogin();
    assert.match(page.data.noticeText, /请输入账号名称/);
  }
  assert.equal(requests.length, 0);
});

test('a changed API target cannot receive credentials from an open demo modal', () => {
  const page = loadEntry();
  page.chooseRole({ currentTarget: { dataset: { role: 'runner' } } });
  page.onInputPassword({ detail: { value: '11' } });
  storage.set(config.STORAGE_KEY_API_BASE, 'https://staff.example.test/api/v1');
  page.onPasswordLogin();
  assert.equal(requests.length, 0);
  assert.equal(page.data.password, '');
  assert.equal(page.data.loginRole, '');
});

test('demo ignores username input, blocks double taps and rejects mismatched roles or shops', async () => {
  for (const other of [DEMO.runner, { ...DEMO.merchant, actorId: 'mer_hot_b' }]) {
    const page = loadEntry();
    page.chooseRole({ currentTarget: { dataset: { role: 'merchant', actorId: 'mer_hot_a' } } });
    page.onInputUsername({ detail: { value: 'admin' } });
    page.onInputPassword({ detail: { value: '11' } });
    const calls = [];
    wx.request = ({ url, data, success }) => {
      calls.push({ url, data });
      success({ statusCode: 200, data: { code: 'OK', data: {
        token: 'other', mock: true, role: other.role, actorId: other.actorId
      } } });
    };
    page.onPasswordLogin();
    page.onPasswordLogin();
    await until(() => !page.data.passwordSubmitting);
    assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/api/v1/auth/workbench/login', '/api/v1/auth/logout']);
    assert.deepEqual(calls[0].data, { username: 'merchant', password: '11' });
    assert.match(page.data.noticeText, /身份不匹配/);
    assert.equal(store.getSession(), null);
    assert.deepEqual(routes, []);
  }
});
