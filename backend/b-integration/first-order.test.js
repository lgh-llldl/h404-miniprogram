'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../db/tests/workbench_server');
const { sandbox, user, tokens } = require('../b-notify/tests/helpers');
const { createConsumer } = require('../b-notify');
const buyer = tokens.customer;
const privateFields = /roomNo|bedLabel|contactName|contactPhone|address|deliveryCode|pickupCode/i;

async function fixture(t, simulate) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_b031$/);
  const { api, url } = await setup(t);
  const ctx = sandbox(t);
  const login = async (role, actorId) => (await api(null, '/auth/workbench', { role, actorId })).token;
  const admin = await login('admin', 'adm_demo');
  const a = await login('merchant', 'mer_hot_a');
  const b = await login('merchant', 'mer_hot_b');
  const store = await login('merchant', 'mer_conv');
  const runner = await login('runner', 'run_demo_001');
  const other = await login('runner', 'run_demo_002');
  const tickets = [];
  const worker = createConsumer({ origin: new URL(url()).origin, mode: 'lease', actorId: 'adm_demo',
    token: admin, file: ctx.file, directory: ctx.directory, pageSize: 50,
    simulatePrint(input) {
      const result = simulate ? simulate(input) : 'printed';
      if (result === 'printed' && input.ticket) tickets.push(input.ticket);
      return result;
    } });
  const box = role => worker.inbox(ctx.handles[role]);
  const trace = () => worker.trace(ctx.handles.admin);
  async function sync() {
    for (let i = 0; i < 12; i++) {
      const r = await worker.sync();
      assert.equal(r.retry + r.conflict + r.dead, 0, JSON.stringify([r, trace().issues]));
      if (!r.acked) return;
    }
    assert.fail('outbox did not drain');
  }
  async function pay(path) {
    const { paymentId } = await api(buyer, path + '/pay', { payChannel: 'wechat_mock' });
    const callback = () => api(buyer, '/mock/payments/' + paymentId + '/succeed', {});
    await callback();
    await callback();
  }
  async function order(items, channel = 'hot_food', noodleQty = 0) {
    const quote = await api(buyer, '/checkout/quote', { channel, addressId: 'addr_demo_001', items, noodleQty });
    const { orderId, deliveryCode } = await api(buyer, '/orders', { quoteId: quote.quoteId, remark: '少辣，寝室312' });
    ctx.directory.customers.set(orderId, user);
    ctx.directory.grants.set(orderId, { userId: user, authorized: true, grantId: 'grant_' + orderId });
    await pay('/orders/' + orderId);
    return { orderId, deliveryCode, quote };
  }
  const manual = token => api(token, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');
  return { printStatus: role => worker.printStatus(ctx.handles[role]), url, api, login, admin, a, b, store, runner, other, tickets, box, trace, sync, pay, order, manual };
}

test('PG hot: two shops, one payment, one trip, one payable', async t => {
  const { api, login, admin, a, b, runner, other, tickets, box, trace, sync, order, manual } = await fixture(t);
  await manual(b);
  const { orderId, deliveryCode, quote } = await order(['sku_hot_a_800','sku_hot_b_800'].map(skuId => ({ skuId, quantity: 1 })));
  assert.deepEqual([quote.totalFen, quote.deliveryFeeFen], [1700, 100]);
  await sync();
  assert.equal(tickets.length, 1);
  assert.match(tickets[0], /少辣/);
  assert.match(tickets[0], /跨店测试 A/);
  assert.doesNotMatch(tickets[0], /跨店测试 B/); assert.match(tickets[0], /订单号  /);
  const mine = async token => (await api(token, '/merchant/orders')).items;
  const [first] = await mine(a), [second] = await mine(b);
  assert.deepEqual([first.kitchenStatus, second.kitchenStatus], ['accepted', 'pending']);
  assert.equal(first.items.length, 1);
  assert.equal(second.items.length, 1);
  assert.doesNotMatch(JSON.stringify(first), /roomNo|contactPhone|(?<![0-9a-f])312(?![0-9a-f])|跨店测试 B/);
  const act = (s, action) => '/merchant/orders/' + s.merchantOrderId + '/' + action;
  await api(a, act(second, 'accept'), {}, 403);
  assert.equal((await api(runner, '/deliveries/available')).items.length, 0);
  for (let i = 0; i < 2; i++) await api(b, act(second, 'accept'), {}, 200, 'POST', 'accept_b');
  await sync();
  assert.equal(tickets.length, 2);
  assert.match(tickets[1], /跨店测试 B/);
  assert.equal(first.displayOrderNo, "500");
  for (const [index, row] of [first, second].entries()) {
    assert.equal(row.displayOrderNo, first.displayOrderNo);
    assert.equal(row.businessDate, first.businessDate);
    assert.ok(tickets[index].split("\n").includes("订单号  " + row.displayOrderNo));
    assert.ok(tickets[index].split("\n").includes("营业日  " + row.businessDate));
    assert.ok(!tickets[index].includes(row.orderNo));
  }
  assert.doesNotMatch(tickets[1], /跨店测试 A/); assert.match(tickets[1], /订单号  /);
  assert.equal(box('a').filter(m => m.purpose === 'new_order').length, 1);
  const pool = (await api(runner, '/deliveries/available')).items;
  assert.equal(pool.length, 1);
  assert.equal(pool[0].merchantCount, 2);
  assert.doesNotMatch(JSON.stringify(pool), privateFields);
  const path = '/deliveries/' + pool[0].taskId;
  const trip = await api(runner, '/deliveries/trips', { taskIds: [pool[0].taskId] });
  assert.deepEqual([trip.orderCount, trip.rewardFen], [1, 150]);
  await api(other, path, null, 403);
  await api(other, path + '/claim', {}, 409);
  await sync();
  let token = runner;
  for (const [merchant, row] of [[a, first], [b, second]]) {
    await api(merchant, act(row, 'ready'), {});
    await sync();
    const detail = await api(token, '/orders/' + orderId);
    assert.ok(detail.address && detail.readyMerchantOrderIds.includes(row.merchantOrderId));
    await api(token, path + '/pickup', { merchantOrderId: row.merchantOrderId, orderNo: row.orderNo });
    if (merchant === a) {
      await api(token, '/auth/logout', {});
      await api(token, '/deliveries/trips', null, 401);
      token = await login('runner', 'run_demo_001');
      const { items } = await api(token, '/deliveries/trips');
      assert.doesNotMatch(JSON.stringify(items), privateFields);
      const task = items[0].tasks[0];
      assert.deepEqual([task.pickedStores.length, task.pendingStores.length], [1, 1]);
    }
  }
  const task = await api(token, path);
  assert.equal(task.status, 'picked_up');
  await api(token, path + '/depart', {});
  const finish = path + '/items/' + task.items[0].itemId + '/complete';
  await api(token, finish, {}, 400);
  const up1 = await api(token, '/uploads/delivery-proof', { taskId: task.taskId, contentType: 'image/png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' });
  for (let i = 0; i < 2; i++) await api(token, finish, { proofPhotoUrl: up1.proofPhotoUrl }, 200, 'POST', 'finish_one');
  await api(token, finish, { proofPhotoUrl: up1.proofPhotoUrl }, 409);
  await sync();
  assert.equal((await api(buyer, '/orders/' + orderId)).deliveryStatus, 'delivered');
  assert.equal(box('customer').filter(m => m.purpose === 'delivered').length, 1);
  assert.doesNotMatch(JSON.stringify(trace()), privateFields);
  assert.equal(tickets.length, 2);
  for (const type of ['payment.succeeded', 'delivery.completed']) {
    assert.equal(trace().events.filter(e => e.eventType === type).length, 1);
  }
  await api(other, '/admin/finance/ledger', null, 403);
  const ledger = await api(admin, '/admin/finance/ledger');
  assert.deepEqual(ledger.items.filter(e => e.entry_type === 'runner_payable').map(e => Number(e.amount_fen)), [150]);
  const today = new Date(Date.now() + 8 * 3600000);
  today.setUTCDate(today.getUTCDate() - (today.getUTCDay() + 6) % 7);
  const week = today.toISOString().slice(0, 10);
  await api(admin, '/admin/finance/generate', { week, reason: 'B03 isolated' });
  const sheets = await api(admin, '/admin/finance/sheets');
  assert.deepEqual(sheets.items.filter(s => s.owner_id === 'run_demo_001').map(s => Number(s.total_fen)), [150]);
  console.log('PG hot', { events: trace().events.length, tickets: tickets.length, unconfigured: ledger.unconfigured.length });
});

// The page definitions and their actual event handlers run here. Only the
// WeChat runtime is substituted. Every request goes to A's PG HTTP server.
function pages(t, url) {
  const { openPage, until } = require('../workbench/tests/page');
  const manager = require('../workbench/miniprogram/session/manager');
  const storage = new Map();
  const origin = new URL(url()).origin;
  let route, modal, page, pending = 0;
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    reLaunch: e => { route = e.url; },
    showModal: m => { modal = m; },
    chooseMedia: opts => opts.success({ tempFiles: [{ tempFilePath: '/tmp/fo_proof.png' }] }),
    getFileSystemManager: () => ({ readFile: ({ success }) => success({ data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }) }),
    request: async ({ url, method, header, data, success, fail }) => {
      pending++;
      try {
        const target = new URL(url);
        const res = await fetch(origin + target.pathname + target.search, { method, headers: header,
          body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(5000) });
        success({ statusCode: res.status, data: await res.json() });
      } catch { fail({}); } finally { pending--; }
    }
  };
  t.after(() => { manager.clearLocalSession(); delete global.wx; });
  const tap = dataset => ({ currentTarget: { dataset } });
  async function enter(id, target) {
    if (page) {
      page.onLogout();
      page.onUnload();
      await until(() => !pending);
      storage.clear();
    }
    const entry = openPage('/pages/entry/index');
    entry.onIdentityLogin(tap({ id }));
    await until(() => !entry.data.submitting);
    assert.equal(route, '/pages/' + target + '/index', entry.data.noticeText);
    page = openPage(route);
    await until(() => !pending && !page.data.loading);
    assert.equal(page.data.actorId, id);
    assert.ok(!page.data.error && !page.data.loadError, page.data.error || page.data.loadError);
    return page;
  }
  async function confirm(method, data, content) {
    modal = null;
    page[method](tap(data));
    assert.ok(modal, method);
    await modal.success({ confirm: true, content });
    await until(() => !pending && !page.data.busy && !page.data.loading);
    assert.ok(!page.data.error && !page.data.loadError, page.data.error || page.data.loadError);
  }
  async function slide(target, data) {
    modal = null;
    await target.onSlideConfirm(tap(data));
    await until(() => !pending && !target.data.busy && !target.data.loading);
    assert.equal(modal, null, 'slide must not open a modal');
    assert.ok(!target.data.error && !target.data.loadError, target.data.error || target.data.loadError);
  }
  return { enter, tap, confirm, slide };
}

test('PG shop: independent pass, noodle benefits, native Page handlers, exception and resume', async t => {
  const { api, url, store, admin, tickets, sync, pay, order, box, trace } = await fixture(t);
  const { enter, tap, confirm, slide } = pages(t, url);
  const channel = 'convenience';
  const pass = await api(buyer, '/membership/purchases', { channel, agreed: true });
  await pay('/membership/purchases/' + pass.purchaseId);
  await sync();
  assert.equal(tickets.length, 0);
  assert.equal((await api(store, '/merchant/orders')).items.length, 0);
  assert.equal(trace().events.filter(e => e.eventType === 'membership.activated').length, 1);
  assert.equal(box('admin').length, 2);
  const remaining = async () => (await api(buyer, '/membership/me')).items
    .find(x => x.channel === channel).remainingFreeNoodleUses;
  assert.equal(await remaining(), 5);
  const items = [{ skuId: 'shop-noodles::普通桶', quantity: 5 }];
  const { orderId, quote, deliveryCode } = await order(items, channel, 5);
  assert.deepEqual([quote.noodleServiceFeeFen, quote.deliveryFeeFen, await remaining()], [0, 0, 0]);
  await sync();
  assert.equal(tickets.length, 0, 'no convenience print despite successful fulfillment');
  const merchant = await enter('mer_conv', 'merchant/home');
  const [row] = merchant.data.orders;
  assert.equal(row.items[0].noodles, 5);
  await confirm('onOrderAction', { id: row.merchantOrderId, action: 'ready' });
  assert.equal(merchant.data.orders[0].kitchenStatus, 'ready');
  const sixth = await api(buyer, '/checkout/quote', { channel, addressId: 'addr_demo_001',
    items: [{ ...items[0], quantity: 1 }], noodleQty: 1 });
  assert.equal(sixth.noodleServiceFeeFen, 100);
  const hot = await api(buyer, '/checkout/quote', { channel: 'hot_food', addressId: 'addr_demo_001',
    items: [{ skuId: 'sku_hot_a_800', quantity: 2 }] });
  assert.equal(hot.deliveryFeeFen, 100);
  let p = await enter('run_demo_001', 'runner/pool');
  assert.equal(p.data.tasks.length, 0);
  await p.onChannel(tap({ channel }));
  const id = p.data.tasks[0].taskId;
  assert.doesNotMatch(JSON.stringify(p.data.tasks), privateFields);
  p.onToggle(tap({ id }));
  await confirm('onClaim', {});
  assert.equal(p.data.trips[0].reward, '¥1.20');
  await p.onDetail(tap({ id }));
  assert.ok(p.data.detail.pending[0].ready);
  await slide(p, { action: 'pickup', sub: row.merchantOrderId });
  assert.equal(p.data.trips[0].tasks[0].status, 'picked_up');
  p = await enter('run_demo_001', 'runner/pool');
  assert.equal(p.data.trips[0].tasks[0].pickedStores.length, 1);
  await p.onDetail(tap({ id }));
  await confirm('onAction', { action: 'exception' }, '模拟交接延迟');
  assert.equal(p.data.trips[0].status, 'exception');
  await sync();
  await api(admin, '/admin/deliveries/' + id + '/resume', { reason: '模拟核实' });
  await p.onRefresh();
  await p.onDetail(tap({ id }));
  await confirm('onAction', { action: 'depart' });
  assert.equal(p.data.trips[0].tasks[0].status, 'delivering');
  await p.onDetail(tap({ id }));
  await slide(p, { action: 'complete' });
  assert.equal(p.data.trips.length, 0);
  await sync();
  assert.equal((await api(buyer, '/orders/' + orderId)).deliveryStatus, 'delivered');
  assert.equal(box('customer').filter(m => m.purpose === 'delivered').length, 1);
  const overview = await enter('adm_demo', 'admin/overview');
  assert.equal(overview.data.orders.length, 1);
  const ledger = await api(admin, '/admin/finance/ledger');
  assert.deepEqual(ledger.items.filter(e => e.entry_type === 'runner_payable').map(e => Number(e.amount_fen)), [120]);
  console.log('PG shop', { events: trace().events.length, tickets: tickets.length, sixth: sixth.noodleServiceFeeFen });
});

test('PG cancellation before acceptance: refund and no fulfillment', async t => {
  const { api, a, admin, runner, tickets, order, manual, sync } = await fixture(t);
  await manual(a);
  const { orderId } = await order([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  await sync();
  const path = '/orders/' + orderId;
  const refund = await api(buyer, path + '/refund', { reason: '模拟取消' });
  assert.deepEqual([refund.status, refund.amountFen], ['succeeded', 1700]);
  await sync();
  assert.equal((await api(buyer, path)).paymentStatus, 'refunded');
  assert.equal((await api(runner, '/deliveries/available')).items.length, 0);
  assert.equal(tickets.length, 0);
  const ledger = await api(admin, '/admin/finance/ledger');
  assert.equal(ledger.items.filter(e => e.entry_type === 'runner_payable').length, 0);
});

test('PG accepted order survives simulated offline printer and unknown receipt', async t => {
  const calls = [];
  const f = await fixture(t, ({ action, jobId }) => {
    calls.push({ action, jobId });
    return ['timeout', 'not_printed', 'printed'][calls.length - 1];
  });
  const { orderId } = await f.order([{ skuId: 'sku_hot_a_800', quantity: 2 }]);
  const first = (await f.api(f.a, '/merchant/orders')).items[0];
  assert.equal(first.orderId, orderId);
  assert.equal(first.kitchenStatus, 'accepted');
  await f.sync();
  assert.equal(f.printStatus('a')[0].status, 'retryable');
  assert.equal(f.tickets.length, 0);
  assert.equal((await f.api(f.a, '/merchant/orders')).items[0].kitchenStatus, 'accepted');
  await f.sync();
  await f.sync();
  assert.deepEqual(calls.map(c => c.action), ['submit', 'query', 'submit']);
  assert.equal(new Set(calls.map(c => c.jobId)).size, 1);
  assert.equal(f.printStatus('a')[0].status, 'printed');
  assert.equal(f.tickets.length, 1);
});
