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
  assert.equal(page.data.statsOpen, false);
  page.toggleStats();
  assert.equal(page.data.statsOpen, true);
  page.toggleStats();
  assert.equal(page.data.statsOpen, false);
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

const response = data => ({ body: { code: 'OK', data, requestId: 'test' } });
const expired = { status: 401, body: { code: 'SESSION_EXPIRED', message: 'expired' } };
const event = dataset => ({ currentTarget: { dataset } });

for (const panel of ['rules','after-sales','identities','settlement']) {
  test(panel + ' redirects once when an admin read expires', async t => {
    const { nav } = setupAdminWx(() => expired);
    t.after(() => { manager.clearLocalSession(); delete global.wx; });
    const page = openPage('/pages/admin/' + panel + '/index');
    await until(() => !page.data.loading);
    assert.equal(nav.length, 1);
    assert.match(nav[0], /entry.*expired/);
    assert.equal(sessionStore.getSession(), null);
  });
}

test('channel load failure never pairs old values with the new channel or enables writes', async t => {
  const posts = [];
  let fail = true;
  setupAdminWx(({ method, path, query, data }) => {
    if (method === 'POST') posts.push(data);
    if (path.endsWith('/pricing')) {
      const store = query.get('channel') === 'convenience';
      if (store && fail) throw Error('offline');
      return response({ current: { revision: store ? 8 : 4, timeoutMinutes: store ? 11 : 5 } });
    }
    return response({ items: [] });
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = openPage('/pages/admin/rules/index');
  await until(() => !page.data.loading);
  assert.equal(page.data.timeoutMinutesInput, '5');
  page.onSelectChannel(event({ channel: 'convenience' }));
  const save = event({ reason: 'fixture' });
  await page.onSavePricing(save);
  await until(() => !page.data.loading);
  await page.onSavePricing(save);
  assert.deepEqual(posts, []);
  assert.ok(page.data.loadError);
  assert.equal(page.data.timeoutMinutesInput, '');
  fail = false;
  page.onRefresh();
  await until(() => !page.data.loading);
  assert.equal(page.data.timeoutMinutesInput, '11');
  await Promise.all([page.onSavePricing(save), page.onSavePricing(save)]);
  await until(() => !page.data.loading);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, 'convenience');
  assert.equal(posts[0].expectedRevision, 8);
});

test('late admin write rejection must not revoke a replacement session', async t => {
  setupAdminWx(({ method }) => method === 'POST' ? expired : response({ items: [] }));
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = openPage('/pages/admin/identities/index');
  await until(() => !page.data.loading);
  const pending = page.onUpdateMerchant(event({ id: 'm', reason: 'fixture', version: 1 }));
  manager.clearLocalSession();
  sessionStore.saveSession(sessionStore.createSession({ token: 'replacement', actorId: 'adm_second',
    role: 'admin', expiresAt: new Date(Date.now() + 3600000).toISOString(), mock: true }));
  await pending;
  assert.equal(sessionStore.getSession()?.actorId, 'adm_second');
});

test('settlement report keeps the requested date while the next date is being edited', async t => {
  setupAdminWx(({ path, query }) => response({
    items: path.endsWith('/daily') ? [{ category: query.get('date'), amount_fen: 80 }] : []
  }));
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = openPage('/pages/admin/settlement/index');
  await until(() => !page.data.loading);
  const edit = value => page.onFieldInput({ ...event({ field: 'date' }), detail: { value } });
  edit('2026-12-21');
  page.onRefresh();
  edit('2026-12-22');
  await until(() => !page.data.loading);
  assert.equal(page.data.date, '2026-12-22');
  assert.equal(page.data.dailyItems[0].category, '2026-12-21');
  assert.equal(page.data.reportDate, page.data.dailyItems[0].category);
});

test('scope denial retains the session, failed refresh blocks stale writes and retry recovers', async t => {
  let denied = false;
  let writes = 0;
  const { nav } = setupAdminWx(({ method }) => {
    if (method === 'POST') writes++;
    if (denied) return { status: 403, body: { code: 'ADMIN_SCOPE_DENIED', message: 'scope' } };
    return response({ items: [] });
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = openPage('/pages/admin/identities/index');
  await until(() => !page.data.loading);
  denied = true;
  await page.loadData();
  assert.ok(page.data.loadError);
  assert.equal(nav.length, 0);
  assert.ok(sessionStore.getSession());
  await page.onUpdateRunner(event({ reason: 'fixture', roleId: 'r', version: 1 }));
  assert.equal(writes, 0);
  denied = false;
  await page.loadData();
  assert.equal(page.data.loadError, '');
  assert.equal(page.data.ready, true);
});

test('UX3 refund requires one fresh confirmation for the displayed amount', async t => {
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const posts=[], dialogs=[];
  setupAdminWx(({method,path})=>{
    if(method==='POST') { posts.push(path); return response({}); }
    return response({items:path.endsWith('/refunds')?[{id:'rf_1',amount_fen:1600,status:'pending'}]:[]});
  });
  wx.showModal=o=>dialogs.push(o);
  const page=openPage('/pages/admin/after-sales/index');
  await until(()=>page.data.ready);
  page.onReasonInput({detail:{value:'已核实'}});
  const tap={currentTarget:{dataset:{refundId:'rf_1'}}};
  const first=page.onApproveRefund(tap);
  await page.onApproveRefund(tap);
  assert.equal(posts.length,0);
  assert.equal(dialogs.length,1);
  assert.match(dialogs[0].content,/rf_1/);
  assert.match(dialogs[0].content,/16/);
  dialogs.shift().success({cancel:true}); await first;
  const reject=page.onRejectRefund(tap);
  dialogs.shift().fail(); await reject;
  const stale=page.onRejectRefund(tap);
  await page.loadData();
  dialogs.shift().success({confirm:true}); await stale;
  assert.equal(posts.length,0);
  const ok=page.onApproveRefund(tap);
  dialogs.shift().success({confirm:true}); await ok;
  assert.equal(posts.length,1);
  await until(()=>!page.data.loading);
  const expired=page.onRejectRefund(tap);
  manager.clearLocalSession();
  dialogs.shift().success({confirm:true}); await expired;
  assert.equal(posts.length,1);
});
