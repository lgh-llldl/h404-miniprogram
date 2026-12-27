const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sessionStore = require('../miniprogram/session/session');
const manager = require('../miniprogram/session/manager');

const ROOT = path.join(__dirname, '../miniprogram');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const tap = dataset => ({ currentTarget: { dataset } });

function loadPage(route) {
  let page;
  global.Page = definition => { page = definition; };
  const file = require.resolve('../miniprogram' + route);
  delete require.cache[file];
  require(file);
  delete global.Page;
  page.data = JSON.parse(JSON.stringify(page.data));
  page.setData = update => Object.assign(page.data, update);
  return page;
}

async function until(done) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('page did not settle');
}

function installWx(role, actorId, handler) {
  const storage = new Map();
  const nav = [];
  const gate = { hold: false, waiting: [] };
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    reLaunch: e => nav.push(['reLaunch', e.url]),
    redirectTo: e => nav.push(['redirectTo', e.url]),
    navigateTo: e => nav.push(['navigateTo', e.url]),
    stopPullDownRefresh: () => {},
    request: ({ url, method, success, fail }) => {
      const u = new URL(url);
      const respond = () => {
        try {
          const res = handler({ method, path: u.pathname, query: u.searchParams });
          success({ statusCode: res.status || 200, data: res.body });
        } catch (err) {
          fail({ errMsg: String(err) });
        }
      };
      if (gate.hold && method === 'GET') gate.waiting.push(respond);
      else setTimeout(respond, 0);
    }
  };
  sessionStore.saveSession(sessionStore.createSession({
    token: 'mock-' + role + '-' + actorId,
    role, actorId,
    merchantId: role === 'merchant' ? actorId : undefined,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: true
  }));
  gate.release = () => { gate.hold = false; const w = gate.waiting; gate.waiting = []; w.forEach(fn => fn()); };
  return { nav, gate, storage };
}

const ok = data => ({ body: { code: 'OK', message: 'ok', data, requestId: 'r' } });

test('workbench buttons disable the default WeChat press flash and do not grey out while busy or loading', () => {
  const wxmls = [];
  const walk = dir => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.wxml')) wxmls.push(full);
    }
  };
  walk(ROOT);
  let buttons = 0;
  for (const file of wxmls) {
    const src = fs.readFileSync(file, 'utf8');
    for (const tag of src.match(/<button\b[^>]*>/g) || []) {
      buttons++;
      assert.match(tag, /hover-class="none"/, file + ' button must set hover-class="none": ' + tag);
      assert.doesNotMatch(tag, /disabled="\{\{[^}]*\b(busy|loading|acceptModeSaving)\b/, file + ' transient disabled flash: ' + tag);
    }
  }
  assert.ok(buttons >= 9, 'expected workbench buttons, found ' + buttons);
  const appWxss = read('app.wxss');
  assert.match(appWxss, /-webkit-tap-highlight-color:\s*transparent/);
  assert.match(appWxss, /button\.button-hover\s*\{\s*opacity:\s*1;?\s*\}/);
  const app = JSON.parse(read('app.json'));
  assert.equal(app.window.backgroundColor, '#f6f3f3');
  assert.equal(app.window.backgroundColorTop, '#f6f3f3');
  assert.equal(app.window.backgroundColorBottom, '#f6f3f3');
  const runner = read('pages/runner/pool/index.wxml');
  assert.doesNotMatch(runner, /<slide-confirm[^>]*disabled="\{\{busy \|\| loading\}\}"/);
  assert.match(runner, /disabled="\{\{!selected\.length\}\}"/, 'claim stays disabled until a task is selected');
});

test('remembered session: entry hides the login form on first render and replaces itself with the role home', async t => {
  const { nav } = installWx('runner', 'run_demo_001', ({ path: p }) => {
    if (p.endsWith('/auth/me')) {
      return ok({ role: 'runner', actorId: 'run_demo_001', active: true });
    }
    return { status: 404, body: { code: 'NOT_FOUND', message: 'nf', data: null } };
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/entry/index');
  page.onLoad({});
  assert.equal(page.data.restoring, true, 'first render must already be in restoring state');
  assert.match(read('pages/entry/index.wxml'), /<view wx:if="\{\{!restoring\}\}" class="section login-card">/);
  page.onShow();
  await until(() => nav.length > 0);
  assert.deepEqual(nav, [['redirectTo', '/pages/runner/pool/index']]);
  assert.equal(page.data.restoring, true, 'login form stays hidden until the redirect happens');
});

test('no remembered session: entry shows the login form immediately', t => {
  installWx('runner', 'run_demo_001', () => ok({}));
  manager.clearLocalSession();
  t.after(() => { delete global.wx; });
  const page = loadPage('/pages/entry/index');
  page.onLoad({});
  assert.equal(page.data.restoring, false);
  page.onShow();
  assert.equal(page.data.restoring, false);
});

const tripRow = status => ({
  tripId: 'trip_1', channel: 'hot_food', status: 'assigned', orderCount: 1, rewardFen: 150,
  tasks: [{ taskId: 'task_1', orderId: 'ord_1', orderNo: 'NO1', status: status || 'assigned',
    pickedStores: [], pendingStores: [{ itemId: 'it_1', merchantOrderId: 'mo_1', merchantName: '热食商家 A' }] }]
});
const poolRow = { taskId: 'task_2', channel: 'hot_food', status: 'unassigned', campusId: 'campus_demo', merchantCount: 1, quotedRewardFen: 150 };

test('runner refresh, channel switch and returning from background keep the current lists until new data arrives', async t => {
  const { gate } = installWx('runner', 'run_demo_001', ({ path: p }) => {
    if (p.endsWith('/deliveries/available')) return ok({ items: [poolRow] });
    if (p.endsWith('/deliveries/trips')) return ok({ items: [tripRow()] });
    return { status: 404, body: { code: 'NOT_FOUND', message: 'nf', data: null } };
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/runner/pool/index');
  page.onLoad();
  page.onShow();
  await until(() => !page.data.loading);
  assert.equal(page.data.tasks.length, 1);
  assert.equal(page.data.trips.length, 1);

  gate.hold = true;
  const refresh = page.onRefresh();
  assert.equal(page.data.loading, true);
  assert.equal(page.data.tasks.length, 1, 'refresh must not blank available tasks');
  assert.equal(page.data.trips.length, 1, 'refresh must not blank trips');
  gate.release();
  await refresh;
  assert.equal(page.data.loading, false);

  gate.hold = true;
  const channel = page.onChannel(tap({ channel: 'convenience' }));
  assert.equal(page.data.trips.length, 1, 'channel switch must not blank trips');
  gate.release();
  await channel;

  page.onHide();
  assert.deepEqual(page.data.trips, [], 'hidden page still clears its data');
  assert.equal(page.data.detail, null);
  gate.hold = true;
  const shown = page.onShow();
  assert.equal(page.data.trips.length, 1, 'returning to the page restores the last view immediately');
  assert.equal(page.data.tasks.length, 0, 'convenience channel had no available tasks');
  gate.release();
  await shown;
  await until(() => !page.data.loading);
  assert.equal(page.data.trips.length, 1);
  page.onUnload();
});

test('runner delivery proof continues after the camera hides and re-shows the page', async t => {
  const posts = [];
  installWx('runner', 'run_demo_001', ({ path: p, method }) => {
    if (p.endsWith('/deliveries/available')) return ok({ items: [] });
    if (p.endsWith('/deliveries/trips')) return ok({ items: [Object.assign(tripRow('picked_up'), {
      tasks: [Object.assign(tripRow().tasks[0], { status: 'picked_up',
        pickedStores: [{ itemId: 'it_1', merchantOrderId: 'mo_1', merchantName: '热食商家 A' }], pendingStores: [] })]
    })] });
    if (p.endsWith('/uploads/delivery-proof')) { posts.push('upload'); return ok({ proofPhotoUrl: 'proof://x' }); }
    if (method === 'POST' && p.includes('/complete')) { posts.push('complete'); return ok({ status: 'delivered', taskId: 'task_1' }); }
    return { status: 404, body: { code: 'NOT_FOUND', message: 'nf', data: null } };
  });
  let page;
  global.wx.chooseMedia = opts => {
    // Opening the camera hides the page; the result arrives after it is shown again.
    page.onHide();
    setTimeout(() => {
      page.onShow();
      opts.success({ tempFiles: [{ tempFilePath: '/tmp/proof.png' }] });
    }, 10);
  };
  global.wx.getFileSystemManager = () => ({ readFile: ({ success }) => success({ data: 'iVBORw0KGgo=' }) });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  page = loadPage('/pages/runner/pool/index');
  page.onLoad();
  page.onShow();
  await until(() => !page.data.loading);
  page.data.detail = { taskId: 'task_1', orderNo: 'NO1', pending: [], canComplete: true, pgActions: false };
  await page.onSlideConfirm(tap({ action: 'complete' }));
  await until(() => posts.includes('complete') && !page.data.loading);
  assert.deepEqual(posts, ['upload', 'complete']);
  page.onUnload();
});

test('admin overview refresh keeps metric values instead of flashing placeholders', async t => {
  const { gate } = installWx('admin', 'adm_demo', ({ path: p }) => {
    if (p.endsWith('/admin/orders')) return ok({ items: [{ orderId: 'ord_1', orderNo: 'NO1', paymentStatus: 'paid', merchantOrders: [] }] });
    return ok({ items: [] });
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/admin/overview/index');
  page.onLoad();
  assert.equal(page.data.loadedOnce, false);
  page.onShow();
  await until(() => !page.data.loading);
  assert.equal(page.data.loadedOnce, true);
  gate.hold = true;
  page.onShow();
  assert.equal(page.data.loading, true);
  assert.equal(page.data.loading && !page.data.loadedOnce, false, 'returning to overview keeps previous metric values');
  assert.equal(page.data.orders.length, 1);
  gate.release();
  await until(() => !page.data.loading);
  const wxml = read('pages/admin/overview/index.wxml');
  assert.equal((wxml.match(/loading="\{\{loading && !loadedOnce\}\}"/g) || []).length, 8);
  assert.doesNotMatch(wxml, /loading="\{\{loading\}\}"/);
});

test('merchant refresh keeps existing orders while loading', async t => {
  const { gate } = installWx('merchant', 'mer_hot_a', ({ path: p }) => {
    if (p.endsWith('/merchant/settings')) return ok({ merchantId: 'mer_hot_a', acceptMode: 'manual', businessStatus: 'open' });
    if (p.endsWith('/merchant/orders')) return ok({ items: [{ merchantOrderId: 'mo_1', merchantId: 'mer_hot_a', orderNo: 'NO1', kitchenStatus: 'pending', items: [{ name: '面', qty: 1, merchantId: 'mer_hot_a' }] }] });
    return ok({ items: [] });
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/merchant/home/index');
  page.onLoad();
  page.onShow();
  await until(() => !page.data.loading);
  assert.equal(page.data.orders.length, 1, page.data.loadError);
  gate.hold = true;
  const refresh = page.onRefresh();
  assert.equal(page.data.loading, true);
  assert.equal(page.data.orders.length, 1, 'refresh must not blank merchant orders');
  gate.release();
  await refresh;
  await until(() => !page.data.loading);
  assert.equal(page.data.orders.length, 1);
  page.onUnload();
});

test('overview distinguishes unavailable metrics from zero, suppresses double taps and handles revocation', async t => {
  let status = 503;
  const { nav } = installWx('admin', 'adm_demo', ({ path }) =>
    path.endsWith('/refunds') ? { status, body: { code: status === 403 ? 'FORBIDDEN' : 'UNAVAILABLE' } } : ok({ items: [] }));
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/admin/overview/index');
  page.onLoad();
  await page.loadData(false);
  assert.equal(page.data.ops.pendingRefunds, '—');
  assert.equal(page.data.ops.openExceptions, 0);
  assert.match(page.data.loadError, /未同步/);
  const target = tap({ url: page.data.panels[0].url });
  page.onNavigate(target);
  page.onNavigate(target);
  assert.equal(nav.length, 1);
  status = 403;
  await page.loadData(false);
  assert.equal(page.data.ops.loaded, false);
  assert.equal(sessionStore.getSession(), null);
  assert.equal(nav.length, 2);
});

test('entry blocks parallel login while restoring or submitting a password', async t => {
  const { gate } = installWx('runner', 'run_demo_001', () => ok({ role: 'runner' }));
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/entry/index');
  page.onLoad({});
  gate.hold = true;
  page.onShow();
  page.setData({ username: 'test', password: 'dummy' });
  page.onPasswordLogin();
  page.submitIdentity({}, 'test');
  assert.equal(page.data.passwordSubmitting, false);
  assert.equal(page.data.submitting, false);
  page.setData({ restoring: false, passwordSubmitting: true });
  page.submitIdentity({}, 'test');
  assert.equal(page.data.submitting, false);
  page.onUnload();
  gate.release();
});

test('failed channel change keeps the original label, drops selection and locks stale tasks until retry', async t => {
  let offline = false;
  installWx('runner', 'run_demo_001', ({ path }) => {
    if (offline) throw Error('offline');
    return ok({ items: path.endsWith('/available') ? [poolRow] : [tripRow()] });
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/runner/pool/index');
  page.onLoad();
  await page.onShow();
  const task = tap({ id: poolRow.taskId });
  page.onToggle(task);
  assert.equal(page.data.selected.length, 1);
  page.data.detail = { destination: 'private-room' };
  page.onHide();
  assert.doesNotMatch(JSON.stringify(page.hiddenView), /private-room/);
  await page.onShow();
  page.onToggle(task);
  offline = true;
  const change = tap({ channel: 'convenience' });
  await page.onChannel(change);
  assert.equal(page.data.channel, 'hot_food');
  assert.equal(page.data.stale, true);
  page.onToggle(task);
  assert.deepEqual(page.data.selected, []);
  assert.equal(page.data.tasks[0].selected, false);
  offline = false;
  await page.onRefresh();
  await page.onChannel(change);
  assert.equal(page.data.channel, 'convenience');
  assert.deepEqual(page.data.tasks, []);
  page.onUnload();
});

test('merchant offline snapshot is read-only and is cleared on identity mismatch', async t => {
  let state = 'online';
  installWx('merchant', 'mer_hot_a', ({ path }) => {
    if (state === 'offline') throw Error('timeout');
    if (path.endsWith('/settings')) return ok({ merchantId: state === 'online' ? 'mer_hot_a' : 'mer_hot_b', acceptMode: 'manual', businessStatus: 'open' });
    return ok({ items: [{ merchantOrderId: 'mo_1', merchantId: 'mer_hot_a', orderNo: 'NO1', kitchenStatus: 'pending', items: [] }] });
  });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/merchant/home/index');
  page.onLoad();
  await page.loadData();
  assert.equal(page.data.orders.length, 1);
  state = 'offline';
  await page.loadData();
  assert.match(page.data.loadError, /暂不可操作/);
  assert.equal(page.data.orders.length, 1);
  page.onOrderAction(tap({ id: 'mo_1', action: 'accept' }));
  assert.equal(page.data.busy, false);
  state = 'changed';
  await page.loadData();
  assert.deepEqual(page.data.orders, []);
  page.onUnload();
});

test('lost completion response after upload refreshes once without claiming success or resending', async t => {
  const writes = [];
  installWx('runner', 'run_demo_001', ({ path, method }) => {
    if (method === 'POST') {
      writes.push(path);
      if (path.endsWith('/delivery-proof')) return ok({ proofPhotoUrl: 'proof://x' });
      throw Error('timeout');
    }
    const trip = tripRow('picked_up');
    trip.tasks[0].pickedStores = trip.tasks[0].pendingStores;
    trip.tasks[0].pendingStores = [];
    return ok({ items: path.endsWith('/available') ? [] : [trip] });
  });
  wx.chooseMedia = opts => opts.success({ tempFiles: [{ tempFilePath: '/tmp/proof.png' }] });
  wx.getFileSystemManager = () => ({ readFile: opts => opts.success({ data: 'iVBORw0KGgo=' }) });
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/runner/pool/index');
  page.onLoad();
  await page.onShow();
  page.data.detail = { taskId: 'task_1', pending: [], canComplete: true };
  const event = tap({ action: 'complete' });
  await Promise.all([page.onSlideConfirm(event), page.onSlideConfirm(event)]);
  assert.equal(writes.length, 2);
  assert.match(writes[1], /complete/);
  assert.match(page.data.notice, /送达结果未确认/);
  assert.equal(page.data.busy, false);
  page.onUnload();
});

test('merchant keeps actionable orders first without changing relative order or dropping history', async t => {
  const statuses = ['ready', 'accepted', 'completed', 'pending', 'preparing'];
  installWx('merchant', 'mer_hot_a', ({ path }) => path.endsWith('/settings') ?
    ok({ merchantId: 'mer_hot_a', acceptMode: 'manual', businessStatus: 'open' }) :
    ok({ items: statuses.map((kitchenStatus, i) => ({
      merchantId: 'mer_hot_a', merchantOrderId: 'mo_' + i, kitchenStatus, items: []
    })) }));
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const page = loadPage('/pages/merchant/home/index');
  page.onLoad();
  await page.loadData();
  assert.deepEqual(page.data.orders.map(o => o.merchantOrderId), ['mo_1', 'mo_3', 'mo_4', 'mo_0', 'mo_2']);
  assert.equal(page.data.summary.total, 5);
  page.onUnload();
});

test('role home templates retain one session action inside the shared header', () => {
  assert.match(read('components/brand-header/index.wxml'), /<slot\s*\/>/);
  for (const role of ['merchant/home', 'admin/overview', 'runner/pool']) {
    const view = read('pages/' + role + '/index.wxml');
    assert.match(view, /<brand-header[^>]+>\s*<session-bar[^>]+bind:action="onLogout"\s*\/>\s*<\/brand-header>/);
    assert.equal((view.match(/<session-bar/g) || []).length, 1);
  }
});
