const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup, single } = require('../../b-notify/tests/helpers');
const { openPage, until } = require('./page');
const tap = dataset => ({ currentTarget: { dataset } });

async function fixture(t) {
  const ctx = await setup(t);
  const storage = new Map();
  const writes = [];
  const uploads = [];
  const selections = [];
  let route, modal, pending = 0, page;
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    reLaunch: e => { route = e.url; },
    showModal: m => { assert.ok(!modal); modal = m; },
    chooseMedia: opts => {
      selections.push(opts.count);
      if (ctx.cancelPhoto) return opts.fail && opts.fail({ errMsg: 'chooseMedia:fail cancel' });
      opts.success({ tempFiles: [{ tempFilePath: '/tmp/proof_test.png' }] });
    },
    getFileSystemManager: () => ({
      readFile: ({ success }) => success({ data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' })
    }),
    request: async ({ url, method, header, data, success, fail }) => {
      const target = new URL(url);
      const path = target.pathname.replace('/api/v1', '');
      pending++;
      try {
        if (method === 'POST' && path === '/uploads/delivery-proof') uploads.push(data.taskId);
        if (method === 'POST' && path.startsWith('/deliveries/')) {
          writes.push({ path, key: header['Idempotency-Key'], body: data });
          if (ctx.offline) return fail({});
        }
        const injected = ctx.inject && ctx.inject(path, data);
        if (injected) return success({ statusCode: 200, data: { code: 'OK', data: injected } });
        const res = await fetch(ctx.origin + target.pathname + target.search,
          { method, headers: header, body: JSON.stringify(data), redirect: 'error' });
        const body = await res.json();
        if (ctx.dropClaim && path.endsWith("/claim")) return fail({});
        success({ statusCode: res.status, data: body });
      } finally { pending--; }
    }
  };
  t.after(() => { require('../miniprogram/session/manager').clearLocalSession(); delete global.wx; });
  async function login(id = 'run_demo_001') {
    if (page) {
      page.onLogout();
      page.onUnload();
      await until(() => !pending);
      storage.clear();
    }
    const entry = openPage('/pages/entry/index');
    entry.onIdentityLogin(tap({ id }));
    await until(() => !entry.data.submitting);
    assert.equal(route, '/pages/runner/pool/index');
    page = openPage(route);
    await until(() => !page.data.loading);
    assert.equal(page.data.actorId, id);
    assert.equal(page.data.error, '');
    return page;
  }
  async function submit(dataset, content) {
    const fn = dataset.action ? 'onAction' : 'onClaim';
    page[fn](tap(dataset));
    page[fn](tap(dataset));
    assert.ok(modal, JSON.stringify(dataset));
    const m = modal;
    modal = null;
    const before = writes.length;
    await m.success({ confirm: true, content });
    assert.equal(writes.length, before + 1);
    assert.ok(writes.at(-1).key);
  }
  // Slide 「我已取餐」 / 「我已送达」 to the right edge: no modal, no pickup code.
  async function slide(dataset, { writesExpected = 1 } = {}) {
    assert.equal(typeof page.onSlideConfirm, 'function');
    const before = writes.length;
    modal = null;
    const first = page.onSlideConfirm(tap(dataset));
    const second = page.onSlideConfirm(tap(dataset));
    await Promise.all([first, second]);
    await until(() => !pending && !page.data.busy && !page.data.loading);
    assert.equal(modal, null, 'slide must not open a confirmation modal');
    assert.equal(writes.length, before + writesExpected);
    if (writesExpected) assert.ok(writes.at(-1).key);
  }
  async function refund(order) {
    const body = { reason: '测试' };
    const { refundId } = await ctx.api('customer', '/orders/' + order.orderId + '/cancel', body);
    await ctx.api('admin', '/admin/refunds/' + refundId + '/approve', body);
    await page.onRefresh();
  }
  return Object.assign(ctx, { storage, writes, uploads, selections, login, submit, slide, refund });
}

test('entry → cross-store pickup → clear storage and re-login → one handoff', async t => {
  const f = await fixture(t);
  const { orderId, shops } = await f.paid();
  let p = await f.login();
  assert.equal(p.data.tasks.length, 1);
  const [{ taskId: id, count, quote }] = p.data.tasks;
  assert.equal(count, 2);
  assert.equal(quote, '¥1.50');
  assert.doesNotMatch(JSON.stringify(p.data), /(?<![0-9a-f])312(?![0-9a-f])|上铺|pickupCode|deliveryCode|address|contact|楼/);
  p.onToggle(tap({ id }));
  await f.submit({});
  const task = () => p.data.trips[0].tasks[0];
  assert.equal(p.data.trips[0].reward, '¥1.50');
  assert.equal(task().pendingStores.length, 2);
  assert.equal(await f.api('r2', '/orders/' + orderId, null, 403), 'FORBIDDEN');
  const opening = p.onDetail(tap({ id }));
  assert.equal(p.data.openingId, id);
  await p.onDetail(tap({ id }));
  assert.equal(p.data.openingId, id);
  await opening;
  assert.equal(p.data.openingId, '');
  assert.match(p.data.detail.destination, /312/);
  assert.ok(p.data.detail.pending.every(s => !s.ready));
  p.onHide();
  assert.equal(p.data.detail, null);
  await p.onShow();
  for (const [role, sub] of [['a', shops.mer_hot_a], ['b', shops.mer_hot_b]]) {
    await f.api(role, '/merchant/orders/' + sub + '/ready', {});
    const orderNo = (await f.api(role, '/merchant/orders')).items[0].orderNo;
    await p.onDetail(tap({ id }));
    assert.equal(p.data.detail.orderNo, orderNo);
    assert.equal(p.data.detail.canComplete, false);
    if (role === 'a') {
      assert.equal(await f.api('r1', '/deliveries/' + id + '/pickup', { merchantOrderId: sub, orderNo: 'WRONG' }, 400), 'VALIDATION_ERROR');
      assert.equal(task().pickedStores.length, 0);
    }
    await f.slide({ action: 'pickup', sub });
    assert.equal(f.writes.at(-1).body.orderNo, orderNo);
    assert.equal(f.writes.at(-1).body.merchantOrderId, sub);
    assert.equal(f.writes.at(-1).body.pickupCode, undefined);
    if (role === 'a') {
      p = await f.login();
      assert.equal(task().status, 'assigned');
      assert.equal(task().pendingStores.length, 1);
      assert.equal(task().pickedStores.length, 1);
      assert.equal(p.data.trips[0].status, 'locked');
    }
  }
  assert.equal(task().status, 'picked_up');
  assert.match(p.data.notice, /已取齐/);
  await p.onDetail(tap({ id }));
  assert.equal(p.data.detail.canComplete, true);
  assert.equal(task().pickedStores.length, 2);
  const itemId = task().pickedStores[0].itemId;
  assert.equal(await f.api('r1', '/deliveries/' + id + '/items/' + itemId + '/complete', {}, 400), 'DELIVERY_PROOF_REQUIRED');
  await f.slide({ action: 'complete' });
  assert.deepEqual(f.selections, [1]);
  assert.deepEqual(f.uploads, [id]);
  assert.deepEqual(f.writes.filter(w => w.path.endsWith('/complete')).map(w => w.path),
    ['/deliveries/' + id + '/complete']);
  assert.match(p.data.notice, /送达凭证/);
  assert.deepEqual(p.data.trips, []);
  assert.doesNotMatch(JSON.stringify([...f.storage]), /312号|上铺|roomNo|deliveryCode|pickupCode/);
  const { path, key } = f.writes.at(-1);
  const { deliveryProofUrl } = await f.api('customer', '/orders/' + orderId);
  assert.ok(deliveryProofUrl);
  assert.deepEqual(f.writes.at(-1).body, { proofPhotoUrl: deliveryProofUrl });
  assert.equal((await f.api('r1', path, { proofPhotoUrl: deliveryProofUrl }, 200, key)).status, 'delivered');
  assert.equal((await f.api('a', '/merchant/orders')).items[0].kitchenStatus, 'completed');
  assert.equal((await f.api('b', '/merchant/orders')).items[0].kitchenStatus, 'completed');
  const msgs = await f.api('customer', '/messages');
  assert.equal(msgs.items.length, 1);
  assert.equal(msgs.items[0].orderId, orderId);
  assert.equal(msgs.unreadCount, 1);
  assert.match(msgs.items[0].content, /订单已送达/);
  assert.equal(msgs.items[0].photoUrl, deliveryProofUrl);
  assert.equal((await f.events('admin')).filter(e => e.eventType === 'delivery.completed').length, 1);
});

test('runner refresh ignores a second tap while the first read is pending', async t => {
  const f = await fixture(t);
  const p = await f.login();
  let reads = 0;
  f.inject = () => { reads += 1; return null; };
  p.data.loading = true;
  await p.onRefresh();
  assert.equal(reads, 0);
  p.data.loading = false;
  await p.onRefresh();
  assert.equal(reads, 2, 'available tasks and trips are fetched once each');
});

test('batch, append, retry, five-order cap, channel separation, cancellation repricing', async t => {
  const f = await fixture(t);
  const orders = [];
  for (let i = 0; i < 6; i++) orders.push(await f.paid(single));
  await f.paid(['sku_conv_test_750'], { channel: 'convenience' });
  const p = await f.login();
  assert.equal(p.data.tasks.length, 6);
  const select = n => p.data.tasks.slice(0, n).forEach(row => p.onToggle(tap({ id: row.taskId })));
  select(6);
  assert.equal(p.data.selected.length, 5);
  assert.match(p.data.error, /5/);
  assert.equal(await f.api('r1', '/deliveries/trips', { taskIds: p.data.tasks.map(x => x.taskId) }, 409),
    'DELIVERY_CAPACITY_EXCEEDED');
  await p.onRefresh();
  f.offline = true;
  select(2);
  await f.submit({});
  assert.match(p.data.notice, /未确认/);
  f.offline = false;
  select(2);
  await f.submit({});
  const trip = () => p.data.trips[0];
  assert.equal(trip().reward, '¥2.60');
  await f.refund(orders[0]);
  assert.equal(trip().reward, '¥1.50');
  select(4);
  await f.submit({ trip: trip().tripId });
  assert.equal(trip().count, 5);
  assert.equal(trip().reward, '¥4.50');
  await p.onChannel(tap({ channel: 'convenience' }));
  assert.equal(p.data.tasks.length, 1);
  assert.equal(p.data.tasks[0].quote, '¥1.20');
  assert.equal(await f.api('r1', '/deliveries/trips',
    { taskIds: [p.data.tasks[0].taskId], tripId: trip().tripId }, 409), 'DELIVERY_CHANNEL_MISMATCH');
  select(1);
  await f.submit({});
  assert.equal(p.data.trips.find(x => x.channel === 'convenience').reward, '¥1.20');
});

test('two runners compete, locked cancellation is recovered as exception', async t => {
  const f = await fixture(t);
  const order = await f.paid(single);
  const p = await f.login();
  const id = p.data.tasks[0].taskId;
  const path = '/deliveries/' + id;
  p.onToggle(tap({ id }));
  await Promise.all([f.submit({}), f.api('r2', path + '/claim', {}).catch(e => assert.match(e.message, /DELIVERY_ALREADY_CLAIMED/))]);
  const other = (await f.api('r2', '/deliveries/trips')).items;
  assert.equal(p.data.trips.length + other.length, 1);
  const page = other.length ? await f.login('run_demo_002') : p;
  const sub = order.shops.mer_hot_a;
  await f.api('a', '/merchant/orders/' + sub + '/ready', {});
  await page.onDetail(tap({ id }));
  await f.slide({ action: 'pickup', sub });
  await f.refund(order);
  assert.equal(page.data.trips[0].status, 'exception');
  assert.deepEqual(page.data.trips[0].tasks, []);
  assert.equal(page.data.trips[0].reward, '¥1.50');
});

test('PG response fixtures only: protected detail, depart and exception payloads', async t => {
  const f = await fixture(t);
  const task = { taskId: 'tsk_pg', tripId: 'trp_pg', orderId: 'ord_pg', status: 'picked_up',
    pendingStores: [], pickedStores: [{ merchantName: '店 A', merchantOrderId: 'mo_pg', itemId: 'i_pg' }] };
  const trip = { status: 'locked', tripId: task.tripId, channel: 'hot_food', rewardFen: 173, orderCount: 1, tasks: [task] };
  const calls = [];
  f.inject = (path, body) => {
    if (path === '/deliveries/trips') return { items: [trip] };
    if (path === '/orders/ord_pg') return { ...task, readyMerchantOrderIds: ['mo_pg'],
      address: { buildingName: '模拟楼', roomNo: '101', bedLabel: '下铺', contactName: 'SECRET', contactPhone: 'SECRET' } };
    if (path === '/deliveries/tsk_pg/depart' || path === '/deliveries/tsk_pg/exception') {
      calls.push({ path, body });
      task.status = path.endsWith('/depart') ? 'delivering' : 'exception';
      if (task.status === 'exception') trip.status = 'exception';
      return { taskId: task.taskId, status: task.status };
    }
  };
  const p = await f.login();
  assert.equal(p.data.trips[0].reward, '¥1.73');
  await p.onDetail(tap({ id: task.taskId }));
  assert.equal(p.data.detail.destination, '模拟楼 · 101 · 下铺');
  assert.ok(!JSON.stringify(p.data).includes('SECRET'));
  await f.submit({ action: 'depart' });
  assert.equal(p.data.trips[0].tasks[0].status, 'delivering');
  await p.onDetail(tap({ id: task.taskId }));
  await f.submit({ action: 'exception' }, '  缺餐  ');
  assert.deepEqual(calls, [
    { path: '/deliveries/tsk_pg/depart', body: {} },
    { path: '/deliveries/tsk_pg/exception', body: { reason: '缺餐' } }
  ]);
  assert.equal(p.data.trips[0].tasks[0].active, false);
  assert.equal(p.data.detail, null);
});

test('claim response lost: refresh restores one task, no automatic repeat or address disclosure', async t => {
  const f = await fixture(t);
  await f.paid(single);
  const p = await f.login();
  const id = p.data.tasks[0].taskId;
  f.dropClaim = true;
  p.onToggle(tap({ id }));
  await f.submit({});
  assert.equal(f.writes.length, 1);
  assert.equal(p.data.trips[0].tasks[0].taskId, id);
  assert.equal(p.data.tasks.length, 0);
  assert.equal(p.data.detail, null);
  const pending = p.onDetail(tap({ id }));
  p.onHide();
  await pending;
  assert.equal(p.data.detail, null);
  assert.deepEqual(p.data.trips, []);
});

test('slide 「我已送达」: cancelling the photo picker resets the slider and completes nothing', async t => {
  const f = await fixture(t);
  await f.paid(single);
  const p = await f.login();
  const id = p.data.tasks[0].taskId;
  p.onToggle(tap({ id }));
  await f.submit({});
  const task = () => p.data.trips[0].tasks[0];
  const sub = task().pendingStores[0].merchantOrderId;
  await f.api('a', '/merchant/orders/' + sub + '/ready', {});
  await p.onDetail(tap({ id }));
  await f.slide({ action: 'pickup', sub });
  assert.equal(task().status, 'picked_up');
  await p.onDetail(tap({ id }));
  assert.equal(p.data.detail.canComplete, true);
  const resetBefore = p.data.slideReset;
  f.cancelPhoto = true;
  await f.slide({ action: 'complete' }, { writesExpected: 0 });
  assert.ok(p.data.slideReset > resetBefore, 'slider reset after cancelled photo');
  assert.equal(p.data.busy, false);
  assert.equal(p.data.trips.length, 1);
  assert.equal(task().status, 'picked_up');
  f.cancelPhoto = false;
  if (!p.data.detail) await p.onDetail(tap({ id }));
  assert.equal(p.data.detail.canComplete, true);
  await f.slide({ action: 'complete' });
  assert.deepEqual(p.data.trips, []);
  assert.match(f.writes.at(-1).path, /\/complete$/);
  assert.ok(f.writes.at(-1).body.proofPhotoUrl);
});

test('runner wxml uses slide-confirm for pickup and delivery instead of buttons', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '../miniprogram');
  const wxml = fs.readFileSync(path.join(root, 'pages/runner/pool/index.wxml'), 'utf8');
  assert.equal(wxml.match(/data-action="complete"/g).length, 1);
  assert.match(wxml, /<slide-confirm[^>]*text="我已取餐"[^>]*bind:confirm="onSlideConfirm"/);
  assert.match(wxml, /<slide-confirm[^>]*text="我已送达"[^>]*bind:confirm="onSlideConfirm"/);
  assert.doesNotMatch(wxml, /按订单号取餐|拍照上传送达凭证/);
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  assert.equal(app.usingComponents['slide-confirm'], '/components/slide-confirm/index');
  for (const f of ['index.js', 'index.wxml', 'index.wxss', 'index.json']) {
    assert.ok(fs.existsSync(path.join(root, 'components/slide-confirm', f)), f);
  }
  const wxss = fs.readFileSync(path.join(root, 'components/slide-confirm/index.wxss'), 'utf8');
  assert.match(wxss, /border-radius:\s*999rpx/);
  assert.match(wxss, /#e10613/i);
  assert.match(wxss, /@keyframes slide-sweep/);
});

test('automatic resume and reconnect keep unchanged picks, never silently shrink a batch', async t => {
  const f = await fixture(t);
  await f.paid(single);
  await f.paid(single);
  const p = await f.login();
  const ids = p.data.tasks.map(row => row.taskId);
  assert.equal(ids.length, 2);
  ids.forEach(id => p.onToggle(tap({ id })));
  p.onHide();
  assert.deepEqual(p.data.selected, []);
  await p.onShow();
  console.log('after resume: selected', p.data.selected.length);
  assert.deepEqual(p.data.selected, ids);
  const reconnect = async () => {
    p.online({ isConnected: true });
    await until(() => !p.data.loading);
  };
  await reconnect();
  assert.deepEqual(p.data.tasks.filter(row => row.selected).map(row => row.taskId), ids);
  const rows = (await f.api('r1', '/deliveries/available?channel=hot_food')).items;
  assert.equal(rows.length, 2);
  f.inject = path => path === '/deliveries/available' ? {items: rows.slice(0, 1)} : null;
  await reconnect();
  assert.equal(p.data.tasks.length, 1);
  assert.equal(p.data.tasks[0].selected, false);
  assert.deepEqual(p.data.selected, []);
  assert.match(p.data.notice, /重新选择/);
  p.onToggle(tap({id: rows[0].taskId}));
  rows[0].quotedRewardFen += 10;
  await reconnect();
  assert.deepEqual(p.data.selected, []);
  assert.match(p.data.notice, /重新选择/);
  assert.equal(f.writes.length, 0);
});

test('quick claim isolates one task from batch selection and appends only to an eligible trip', async t => {
  const f = await fixture(t);
  for(let i=0;i<3;i++) await f.paid(single);
  const p=await f.login();
  const [a,b,c]=p.data.tasks.map(t=>t.taskId);
  p.onToggle(tap({id:a}));
  await f.submit({single:b});
  assert.equal(f.writes[0].path,'/deliveries/'+b+'/claim');
  assert.equal(p.data.trips[0].count,1);
  assert.ok(p.data.tasks.some(t=>t.taskId===a));
  const trip=p.data.trips[0];
  await f.submit({single:c});
  assert.equal(f.writes[1].body.tripId,trip.tripId);
  assert.equal(p.data.trips.length,1);
  assert.equal(p.data.trips[0].count,2);
  for(const patch of [{count:5},{status:'locked'},{status:'exception'},{channel:'convenience'}]){
    p.setData({trips:[{...trip,...patch}],error:''});
    p.onClaim(tap({single:a}));
    assert.ok(p.data.error);
    assert.equal(p.data.busy,false);
  }
  assert.equal(f.writes.length,2);
});
