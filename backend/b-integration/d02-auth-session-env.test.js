'use strict';
/**
 * D02 formal customer login, session lifecycle, 401 single-retry recovery,
 * explicit logout, backend WeChat login gate, and customer/workbench env config
 * on real local isolated PostgreSQL 17.12.
 *
 * Simulated WeChat miniprogram runtime; no WeChat DevTools / iOS / Android / real cloud / public network.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { assertMigrationIntegrity, withTempMigrationsCopy } = require('./migration_integrity');

const ROOT = path.resolve(__dirname, '../..');

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_d02$/);
  const s = await setup(t);
  const { api, db } = s;
  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'd02-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined && opts.key !== null) headers['idempotency-key'] = opts.key || randomUUID();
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
  const count = async (sql, params = []) => Number((await db.one(sql, params)).n);
  return { ...s, api, db, raw, count };
}

function installWx(base, opts = {}) {
  const storage = new Map(Object.entries(opts.storage || {}));
  const log = { logins: 0, requests: [] };
  let envVersion = opts.envVersion || 'develop';
  let loginCode = opts.loginCode || 'customer';
  let force401Path = null;

  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion } }),
    login: o => {
      log.logins += 1;
      setTimeout(() => {
        if (o && o.success) o.success({ code: loginCode });
      }, 2);
    },
    getStorageSync: k => (storage.has(k) ? structuredClone(storage.get(k)) : ''),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    clearStorageSync: () => storage.clear(),
    request(o) {
      const u = new URL(o.url);
      const relPath = u.pathname.replace('/api/v1', '');
      const rec = {
        method: o.method,
        path: relPath,
        auth: o.header && o.header.Authorization ? o.header.Authorization : null,
        key: o.header && o.header['Idempotency-Key'] ? o.header['Idempotency-Key'] : null,
      };
      log.requests.push(rec);
      if (force401Path && relPath === force401Path) {
        rec.status = 401;
        rec.code = 'UNAUTHORIZED';
        setTimeout(() => o.success({
          statusCode: 401,
          data: { code: 'UNAUTHORIZED', message: '凭证无效', data: null, requestId: 'forced-401' },
        }), 1);
        return;
      }
      fetch(base + relPath + u.search, {
        method: o.method,
        headers: o.header,
        body: o.method === 'POST' || o.method === 'PATCH' ? JSON.stringify(o.data || {}) : undefined,
      }).then(async r => {
        const data = await r.json();
        rec.status = r.status;
        rec.code = data.code;
        o.success({ statusCode: r.status, data });
      }, e => o.fail({ errMsg: String(e) }));
    },
  };
  global.wx = wx;
  return {
    wx,
    storage,
    log,
    setEnvVersion(v) { envVersion = v; },
    setLoginCode(c) { loginCode = c; },
    setForce401Path(p) { force401Path = p; },
  };
}

function loadCustomerModules() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/utils/env.js') || key.includes('/utils/auth.js') || key.includes('/utils/vip.js') || key.includes('/utils/orderApi.js')) {
      delete require.cache[key];
    }
  }
  return {
    env: require(path.join(ROOT, 'utils/env')),
    auth: require(path.join(ROOT, 'utils/auth')),
    vip: require(path.join(ROOT, 'utils/vip')),
    orderApi: require(path.join(ROOT, 'utils/orderApi')),
  };
}

test('D02.1 wx.login -> /auth/wechat issues PG session, persists h404_session, /auth/me verifies identity, recovers after clearStorageSync', async t => {
  const f = await fixture(t);
  const wxEnv = installWx(f.url(), { storage: { h404_api_base_url: f.url() }, loginCode: 'd02-student-alpha' });
  const { auth, vip } = loadCustomerModules();

  const sess1 = await auth.ensureSession();
  assert.ok(sess1.token.startsWith('test.'), 'server issued real PG session token');
  assert.equal(sess1.role, 'customer');
  assert.ok(sess1.userId.startsWith('usr_'));
  assert.ok(sess1.expiresAt && !Number.isNaN(Date.parse(sess1.expiresAt)), 'expiresAt returned as valid ISO timestamp');

  const persisted = wxEnv.wx.getStorageSync('h404_session');
  assert.equal(persisted.token, sess1.token);
  assert.equal(persisted.userId, sess1.userId);
  assert.equal(persisted.expiresAt, sess1.expiresAt);

  const me = await auth.fetchMe();
  assert.equal(me.userId, sess1.userId);
  assert.equal(me.role, 'customer');

  // Clear local storage and restore API base URL -> re-login transparently restores same userId
  wxEnv.wx.clearStorageSync();
  wxEnv.wx.setStorageSync('h404_api_base_url', f.url());
  assert.equal(auth.getSession(), null);

  const orders = await vip.request('/orders');
  assert.ok(Array.isArray(orders.items));
  const sess2 = auth.getSession();
  assert.ok(sess2 && sess2.token !== sess1.token, 'fresh session issued after storage clear');
  assert.equal(sess2.userId, sess1.userId, 'same wechat identity maps to same PG userId');
  assert.equal(wxEnv.log.logins, 2);
});

test('D02.2 single-flight login: 5 concurrent customer requests with empty storage trigger only 1 /auth/wechat call', async t => {
  const f = await fixture(t);
  const wxEnv = installWx(f.url(), { storage: { h404_api_base_url: f.url() }, loginCode: 'd02-singleflight' });
  const { vip } = loadCustomerModules();

  const results = await Promise.all([
    vip.request('/orders'),
    vip.request('/orders'),
    vip.request('/membership/me'),
    vip.request('/membership/me'),
    vip.request('/orders'),
  ]);
  assert.equal(results.length, 5);
  const authCalls = wxEnv.log.requests.filter(r => r.path === '/auth/wechat');
  assert.equal(authCalls.length, 1, 'exactly 1 /auth/wechat call for 5 concurrent requests');
  assert.equal(wxEnv.log.logins, 1, 'exactly 1 wx.login() call');
  const tokensUsed = new Set(wxEnv.log.requests.filter(r => r.path !== '/auth/wechat').map(r => r.auth));
  assert.equal(tokensUsed.size, 1, 'all 5 concurrent requests share the single issued token');
});

test('D02.3 401 automatic re-login & single retry preserves Idempotency-Key with zero duplicate rows; persistent 401 stops cleanly', async t => {
  const f = await fixture(t);
  const wxEnv = installWx(f.url(), { storage: { h404_api_base_url: f.url() }, loginCode: 'customer' });
  const { auth, vip, orderApi } = loadCustomerModules();

  // First login and place a paid order as demo customer
  const initialSession = await auth.ensureSession();
  const quote = await vip.request('/checkout/quote', {
    channel: 'hot_food',
    addressId: 'addr_demo_001',
    items: [{ skuId: 'solo', quantity: 2 }],
    noodleQty: 0,
  });
  const created = await vip.request('/orders', { quoteId: quote.quoteId, remark: 'D02 401 test', agreed: true });
  const payment = await vip.request('/orders/' + created.orderId + '/pay', { payChannel: 'wechat_mock' });
  await vip.request('/mock/payments/' + payment.paymentId + '/succeed', {});

  // Expire/revoke session in PostgreSQL directly
  await f.db.query("UPDATE sessions SET revoked_at = now() WHERE expires_at > now()");

  const beforeReqCount = wxEnv.log.requests.length;
  const fixedIdemKey = 'd02-idem-' + randomUUID();
  const asRes = await orderApi.submitAfterSales(created.orderId, '少了一份配菜（401自动续期验证）', fixedIdemKey);
  assert.ok(asRes && asRes.ticketId, 'after-sales succeeded after 401 re-login retry');

  const afterReqs = wxEnv.log.requests.slice(beforeReqCount);
  const asCalls = afterReqs.filter(r => r.path === '/orders/' + created.orderId + '/after-sales');
  assert.equal(asCalls.length, 2, 'initial 401 + single retry');
  assert.equal(asCalls[0].status, 401);
  assert.equal(asCalls[1].status, 200);
  assert.equal(asCalls[0].key, fixedIdemKey);
  assert.equal(asCalls[1].key, fixedIdemKey, 'retry MUST preserve exact Idempotency-Key');
  assert.notEqual(asCalls[0].auth, asCalls[1].auth, 'retry uses newly issued session token');
  assert.notEqual(auth.getSession().token, initialSession.token);
  assert.equal(await f.count('SELECT count(*) n FROM after_sales_tickets WHERE order_id = $1', [created.orderId]), 1);

  // Persistent 401 must NOT loop infinitely: 1 initial + 1 re-login + 1 retry -> rejects with 401
  const beforeLoopReqs = wxEnv.log.requests.length;
  wxEnv.setForce401Path('/orders');
  await assert.rejects(
    vip.request('/orders'),
    err => err && err.statusCode === 401 && err.code === 'UNAUTHORIZED'
  );
  wxEnv.setForce401Path(null);
  const loopReqs = wxEnv.log.requests.slice(beforeLoopReqs);
  assert.equal(loopReqs.filter(r => r.path === '/orders').length, 2, 'at most 2 attempts on persistent 401');
  assert.equal(loopReqs.filter(r => r.path === '/auth/wechat').length, 1, 'at most 1 re-login on persistent 401');
});

test('D02.4 explicit logout revokes session in PostgreSQL and clears local h404_session', async t => {
  const f = await fixture(t);
  const wxEnv = installWx(f.url(), { storage: { h404_api_base_url: f.url() }, loginCode: 'd02-logout-user' });
  const { auth } = loadCustomerModules();

  const sess = await auth.ensureSession();
  const meBefore = await f.raw(sess.token, '/auth/me');
  assert.equal(meBefore.status, 200);

  const out = await auth.logout();
  assert.equal(out.cleared, true);
  assert.equal(out.serverRevoked, true);
  assert.equal(auth.getSession(), null, 'local h404_session cleared');
  assert.equal(wxEnv.wx.getStorageSync('h404_session'), '');

  // Subsequent use of old token MUST return 401 from PostgreSQL
  const meAfter = await f.raw(sess.token, '/auth/me');
  assert.equal(meAfter.status, 401);
  const ordersAfter = await f.raw(sess.token, '/orders');
  assert.equal(ordersAfter.status, 401);
});

test('D02.5 customer & workbench env config matrix (develop/trial/release), no hardcoded LAN IP or demo token', async () => {
  const { env } = loadCustomerModules();
  const wbConfig = require(path.join(ROOT, 'backend/workbench/miniprogram/config/index.js'));
  const wbRequest = require(path.join(ROOT, 'backend/workbench/miniprogram/api/request.js'));

  // Source hygiene checks
  for (const rel of ['utils/vip.js', 'utils/auth.js', 'utils/env.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /172\.20\.10\.7/, rel + ' must not contain hardcoded LAN IP');
    assert.doesNotMatch(src, /mock-customer-usr_customer_demo/, rel + ' must not contain hardcoded demo token');
  }

  // Customer develop: default loopback + storage override
  const devStorage = new Map();
  const devWx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: k => devStorage.get(k) || '',
  };
  assert.equal(env.resolveApiBaseUrl({ wx: devWx }), 'http://127.0.0.1:18080/api/v1');
  devStorage.set('h404_mock_base_url', 'http://127.0.0.1:19999/api/v1/');
  assert.equal(env.resolveApiBaseUrl({ wx: devWx }), 'http://127.0.0.1:19999/api/v1');
  devStorage.set('h404_api_base_url', 'http://127.0.0.1:18888/api/v1');
  assert.equal(env.resolveApiBaseUrl({ wx: devWx }), 'http://127.0.0.1:18888/api/v1');

  // Customer trial & release: reject empty, ignore storage, reject HTTP/localhost/LAN, accept valid HTTPS
  for (const ver of ['trial', 'release']) {
    const poisonedWx = {
      getAccountInfoSync: () => ({ miniProgram: { envVersion: ver } }),
      getStorageSync: () => 'http://172.20.10.7:18080/api/v1',
    };
    assert.throws(() => env.resolveApiBaseUrl({ wx: poisonedWx }), { code: 'API_BASE_URL_UNCONFIGURED' });
    for (const bad of [
      'http://api.h404.example.com/api/v1',
      'https://localhost:8443/api/v1',
      'https://127.0.0.1:8443/api/v1',
      'https://172.20.10.7:8443/api/v1',
      'https://192.168.1.10/api/v1',
      'https://10.0.0.8/api/v1',
    ]) {
      assert.throws(() => env.resolveApiBaseUrl({ wx: poisonedWx, configuredBaseUrl: bad }), { code: 'INSECURE_API_BASE_URL' });
    }
    assert.equal(
      env.resolveApiBaseUrl({ wx: poisonedWx, configuredBaseUrl: 'https://api.h404.campus.edu.cn/api/v1/' }),
      'https://api.h404.campus.edu.cn/api/v1'
    );
  }

  // Workbench develop / trial / release matrix
  assert.equal(wbConfig.ENV_CONFIGS.trial.apiBaseUrl, '');
  assert.equal(wbConfig.ENV_CONFIGS.release.apiBaseUrl, '');
  const wbDevWx = { getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }), getStorageSync: () => '' };
  assert.equal(wbConfig.resolveApiBaseUrl('develop', wbDevWx), 'http://127.0.0.1:18080/api/v1');
  for (const ver of ['trial', 'release']) {
    const poisonedWbWx = {
      getAccountInfoSync: () => ({ miniProgram: { envVersion: ver } }),
      getStorageSync: () => 'http://172.20.10.7:18080/api/v1',
    };
    assert.throws(() => wbConfig.resolveApiBaseUrl(ver, poisonedWbWx), { code: 'API_BASE_URL_UNCONFIGURED' });
    for (const bad of [
      'http://wb.h404.example.com/api/v1',
      'https://127.0.0.1/api/v1',
      'https://172.20.10.7/api/v1',
      'https://localhost/api/v1',
    ]) {
      assert.throws(() => wbConfig.resolveApiBaseUrl(ver, poisonedWbWx, bad), { code: 'INSECURE_API_BASE_URL' });
    }
    assert.equal(
      wbConfig.resolveApiBaseUrl(ver, poisonedWbWx, 'https://wb.h404.campus.edu.cn/api/v1/'),
      'https://wb.h404.campus.edu.cn/api/v1'
    );
    // workbench request() rejects cleanly when unconfigured or insecure
    global.wx = poisonedWbWx;
    await assert.rejects(wbRequest.request({ url: '/admin/orders', auth: false, envVersion: ver }), { code: 'API_BASE_URL_UNCONFIGURED' });
    await assert.rejects(
      wbRequest.request({ url: '/admin/orders', auth: false, envVersion: ver, baseUrl: 'http://172.20.10.7:18080/api/v1' }),
      { code: 'INSECURE_API_BASE_URL' }
    );
  }
});

test('D02.6 backend WeChat login gate, PROD_LOCKED, and migration/menu integrity', async t => {
  const runtime = require(path.join(ROOT, 'backend/db/runtime'));
  const deployConfig = require(path.join(ROOT, 'backend/deploy/config'));
  const pgAuth = require(path.join(ROOT, 'backend/db/pg_auth'));

  // simulationOnly blocks H404_WECHAT_LOGIN_ENABLED=1 and PROD_LOCKED
  assert.throws(() => runtime.simulationOnly({ H404_WECHAT_LOGIN_ENABLED: '1' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => runtime.localOnly({ APP_ENV: 'production' }), /PROD_LOCKED/);

  // checkWechatLoginProfile rejects missing credentials or HTTP/LAN URLs, and remains PROD_LOCKED even when complete
  assert.deepEqual(deployConfig.checkWechatLoginProfile({ H404_WECHAT_LOGIN_MODE: 'mock' }), { enabled: false, mode: 'mock' });
  assert.throws(
    () => deployConfig.checkWechatLoginProfile({ H404_WECHAT_LOGIN_ENABLED: '1', H404_WECHAT_APP_ID: 'wx123' }),
    /INVALID_WECHAT_LOGIN_CONFIG/
  );
  assert.throws(
    () => deployConfig.checkWechatLoginProfile({
      H404_WECHAT_LOGIN_ENABLED: '1',
      H404_WECHAT_APP_ID: 'wx1234567890',
      H404_WECHAT_APP_SECRET: 'sec_abcdef123456',
      H404_API_PUBLIC_BASE_URL: 'http://api.h404.campus.edu.cn/api/v1',
    }),
    /INVALID_WECHAT_LOGIN_CONFIG/
  );
  assert.throws(
    () => deployConfig.checkWechatLoginProfile({
      H404_WECHAT_LOGIN_ENABLED: '1',
      H404_WECHAT_APP_ID: 'wx1234567890',
      H404_WECHAT_APP_SECRET: 'sec_abcdef123456',
      H404_API_PUBLIC_BASE_URL: 'https://172.20.10.7/api/v1',
    }),
    /INVALID_WECHAT_LOGIN_CONFIG/
  );
  assert.throws(
    () => deployConfig.checkWechatLoginProfile({
      H404_WECHAT_LOGIN_ENABLED: '1',
      H404_WECHAT_APP_ID: 'wx1234567890',
      H404_WECHAT_APP_SECRET: 'sec_abcdef123456',
      H404_API_PUBLIC_BASE_URL: 'https://api.h404.campus.edu.cn/api/v1',
    }),
    /PROD_LOCKED/
  );

  // pg_auth never calls public network fetch when loginTransport is absent
  const origEnv = process.env;
  process.env = { ...origEnv, H404_WECHAT_LOGIN_MODE: 'wechat', H404_WECHAT_LOGIN_ENABLED: '1', H404_WECHAT_APP_ID: 'wx1234567890' };
  t.after(() => { process.env = origEnv; });
  const network = t.mock.method(global, 'fetch', async () => { throw new Error('public network forbidden'); });
  await assert.rejects(pgAuth.route({}, 'POST', '/auth/wechat', { code: 'live-code' }), { code: 'LOGIN_DISABLED' });
  assert.equal(network.mock.callCount(), 0);

  // Integrity: historical migrations 0001-0023 (filenames + SHA-256 hashes) untouched since D01 base commit;
  // only strictly-numbered unique incremental migrations (> 0023) may be added.
  const migCheck = assertMigrationIntegrity({
    root: ROOT,
    baselineRef: '7a88486cc50d168c003bc3790fe63945541c0684',
  });
  assert.equal(migCheck.baselineCount, 23);
  assert.equal(migCheck.baselineMaxNum, 23);

  const diffFiles = execFileSync(
    'git',
    ['diff', '--name-only', '7a88486cc50d168c003bc3790fe63945541c0684', '--', 'data/menu.js', 'AGENTS.md', 'docs/DEVELOPMENT_STANDARD.md'],
    { cwd: ROOT, encoding: 'utf8' }
  ).trim();
  assert.equal(diffFiles, '', 'data/menu.js, AGENTS.md, DEVELOPMENT_STANDARD.md must remain untouched');
});

test('D02.7 migration integrity negative: tampering baseline migration content fails', () => {
  withTempMigrationsCopy(ROOT, tmpDir => {
    const target = path.join(tmpDir, '0023_customer_after_sales.sql');
    fs.appendFileSync(target, '\n-- tampered\n', 'utf8');
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7a88486cc50d168c003bc3790fe63945541c0684',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_TAMPERED' }
    );
  });
});

test('D02.8 migration integrity negative: deleting baseline migration fails', () => {
  withTempMigrationsCopy(ROOT, tmpDir => {
    fs.unlinkSync(path.join(tmpDir, '0023_customer_after_sales.sql'));
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7a88486cc50d168c003bc3790fe63945541c0684',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_DELETED' }
    );
  });
});

test('D02.9 migration integrity negative: duplicate migration numbering fails', () => {
  // Duplicate against baseline number (0023)
  withTempMigrationsCopy(ROOT, tmpDir => {
    fs.writeFileSync(path.join(tmpDir, '0023_duplicate_baseline.sql'), '-- dup\n', 'utf8');
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7a88486cc50d168c003bc3790fe63945541c0684',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_DUPLICATE_NUMBER' }
    );
  });
  // Duplicate against incremental migration number (0024)
  withTempMigrationsCopy(ROOT, tmpDir => {
    fs.writeFileSync(path.join(tmpDir, '0024_duplicate_incremental.sql'), '-- dup\n', 'utf8');
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7a88486cc50d168c003bc3790fe63945541c0684',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_DUPLICATE_NUMBER' }
    );
  });
});
