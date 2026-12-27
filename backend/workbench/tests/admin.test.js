const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openPage, until } = require('./page');
const sessionStore = require('../miniprogram/session/session');
const manager = require('../miniprogram/session/manager');

function setupAdminWx(handler) {
  const storage = new Map();
  const nav = [];
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    navigateTo: e => { nav.push(e.url); },
    reLaunch: e => { nav.push(e.url); },
    stopPullDownRefresh: () => {},
    request: ({ url, method, header, data, success, fail }) => {
      try {
        const u = new URL(url);
        const res = handler({ method, path: u.pathname, query: u.searchParams, header, data });
        setTimeout(() => success({ statusCode: res.status || 200, data: res.body }), 0);
      } catch (err) {
        setTimeout(() => fail({ errMsg: String(err) }), 0);
      }
    }
  };
  sessionStore.saveSession(sessionStore.createSession({
    token: 'mock-admin-adm_demo',
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: true
  }));
  return { storage, nav };
}

test('admin overview loads live ops counts and navigates to all 4 operational panels', async t => {
  const { nav } = setupAdminWx(({ path }) => {
    if (path.endsWith('/admin/orders')) {
      return { body: { code: 'OK', message: 'ok', data: { items: [{ orderId: 'ord_1', orderNo: 'NO1', channel: 'hot_food', totalFen: 1600, paymentStatus: 'paid', fulfillmentStatus: 'preparing', merchantOrders: [{ merchantOrderId: 'mo_1', merchantId: 'mer_hot_a', kitchenStatus: 'pending', pickupCode: 'A1' }] }] }, requestId: 'r1' } };
    }
    if (path.endsWith('/admin/after-sales')) return { body: { code: 'OK', message: 'ok', data: { items: [{ ticketId: 'ast_1', status: 'open' }] }, requestId: 'r2' } };
    if (path.endsWith('/admin/refunds')) return { body: { code: 'OK', message: 'ok', data: { items: [{ id: 'rf_1', status: 'pending' }] }, requestId: 'r3' } };
    if (path.endsWith('/admin/exceptions')) return { body: { code: 'OK', message: 'ok', data: { items: [{ order_id: 'ord_1', status: 'open' }] }, requestId: 'r4' } };
    if (path.endsWith('/admin/merchants')) return { body: { code: 'OK', message: 'ok', data: { items: [{ id: 'mer_hot_a', business_status: 'open' }] }, requestId: 'r5' } };
    if (path.endsWith('/admin/runners')) return { body: { code: 'OK', message: 'ok', data: { items: [{ role_id: 'rol_1', status: 'active' }] }, requestId: 'r6' } };
    return { status: 404, body: { code: 'NOT_FOUND', message: 'not found', data: null, requestId: 'r404' } };
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });

  const page = openPage('/pages/admin/overview/index');
  await until(() => !page.data.loading);
  assert.equal(page.data.summary.total, 1);
  assert.equal(page.data.ops.loaded, true);
  assert.equal(page.data.ops.openAfterSales, 1);
  assert.equal(page.data.ops.pendingRefunds, 1);
  assert.equal(page.data.ops.openExceptions, 1);
  assert.equal(page.data.ops.activeMerchants, 1);
  assert.equal(page.data.ops.activeRunners, 1);

  for (const panel of page.data.panels) {
    page.onNavigate({ currentTarget: { dataset: { url: panel.url } } });
  }
  assert.deepEqual(nav, [
    '/pages/admin/identities/index',
    '/pages/admin/rules/index',
    '/pages/admin/after-sales/index',
    '/pages/admin/settlement/index'
  ]);
});

test('admin operational pages validate mandatory reason and send Idempotency-Key', async t => {
  const posts = [];
  setupAdminWx(({ method, path, header, data }) => {
    if (method === 'POST') {
      posts.push({ path, key: header['Idempotency-Key'], data });
      return { body: { code: 'OK', message: 'ok', data: { ok: true }, requestId: 'rp' } };
    }
    if (path.endsWith('/admin/after-sales')) return { body: { code: 'OK', message: 'ok', data: { items: [{ ticketId: 'ast_1', ticketNo: 'AS1', orderId: 'ord_1', status: 'open', description: '少一杯可乐', totalFen: 1600 }] }, requestId: 'r1' } };
    if (path.endsWith('/admin/refunds')) return { body: { code: 'OK', message: 'ok', data: { items: [{ id: 'rf_1', order_id: 'ord_1', amount_fen: 1600, status: 'pending' }] }, requestId: 'r2' } };
    return { body: { code: 'OK', message: 'ok', data: { items: [] }, requestId: 'r0' } };
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });

  const page = openPage('/pages/admin/after-sales/index');
  await until(() => !page.data.loading);
  assert.equal(page.data.tickets.length, 1);
  assert.equal(page.data.refunds.length, 1);

  // Missing reason rejected client-side
  await page.onDecideAfterSale({ currentTarget: { dataset: { ticketId: 'ast_1', status: 'resolved' } } });
  assert.match(page.data.actionError, /必填/);
  assert.equal(posts.length, 0);

  // With reason sends POST + Idempotency-Key
  page.onReasonInput({ detail: { value: '已核实少餐并处理' } });
  await page.onDecideAfterSale({ currentTarget: { dataset: { ticketId: 'ast_1', status: 'resolved' } } });
  await until(() => !page.data.saving && !page.data.loading);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].key && posts[0].key.length >= 8);
  assert.equal(posts[0].data.status, 'resolved');
  assert.equal(posts[0].data.reason, '已核实少餐并处理');
});
