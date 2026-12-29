const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('../../b-notify/tests/helpers');

const { openPage, until } = require('./page');
test('entry → merchant A/B and convenience via loopback Mock', async t => {
  const { origin, api, paid, manual, w, box } = await setup(t);
  const storage = new Map();
  let pending = 0;
  let route, modal, online, fault, pause, injected;
  const writes = [];
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    reLaunch: e => { route = e.url; },
    showModal: m => { assert.ok(!modal); modal = m; },
    onNetworkStatusChange: fn => { online = fn; },
    offNetworkStatusChange: () => { online = null; },
    request: async ({ url, method, header, data, success, fail }) => {
      const path = new URL(url).pathname;
      if (path.includes('/merchant/') && method !== 'GET') {
        writes.push(header['Idempotency-Key']);
        if (fault === 'offline') return fail({});
        if (fault === 'sold_out') return success({ statusCode: 409,
          data: { code: 'ORDER_STATE_CONFLICT', message: '暂停接单 sold_out', data: null } });
      }
      if (fault === 'expired') return success({ statusCode: 401, data: { code: 'SESSION_EXPIRED' } });
      pending++;
      const res = await fetch(origin + path, { method, headers: header, body: JSON.stringify(data) });
      const body = await res.json();
      if (fault === 'lost' && method === 'POST') { pending--; return fail({}); }
      pending--;
      if (pause && path.endsWith('/settings')) body.data.pauseReason = pause;
      if (injected && path.endsWith('/merchant/orders')) injected(body.data.items[0]);
      success({ statusCode: res.status, data: body });
    }
  };
  t.after(() => { delete global.wx; });
  const tap = dataset => ({ currentTarget: { dataset } });
  let page;
  async function login(id) {
    const entry = openPage('/pages/entry/index');
    assert.ok(entry.data.identities.some(i => i.id === id));
    entry.onIdentityLogin(tap({ id }));
    await until(() => !entry.data.submitting);
    assert.equal(route, '/pages/merchant/home/index', entry.data.noticeText);
    page = openPage(route);
    await until(() => !page.data.loading);
    assert.equal(page.data.merchantId, id, page.data.loadError);
  }
  function logout() {
    page.onLogout();
    assert.deepEqual(page.data.orders, []);
    page.onUnload();
  }
  async function confirm(content) {
    const m = modal;
    modal = null;
    await m.success({ confirm: true, content });
    await until(() => !page.data.loading && !page.data.acceptModeSaving && !page.data.busy);
  }
  async function act(action, content) {
    const event = tap({ id: page.data.orders[0].merchantOrderId, action });
    page.onOrderAction(event);
    page.onOrderAction(event);
    const pending = confirm(content);
    const valid = action !== 'reject' || content.trim();
    const seen = page.data.pendingAction;
    const target = page.data.actionOrderId;
    await pending;
    if (valid) assert.equal(seen, action);
    assert.equal(target, event.currentTarget.dataset.id);
    assert.equal(page.data.pendingAction, '');
  }
  await login('mer_hot_a');
  let repeatedReads = 0;
  injected = () => { repeatedReads += 1; };
  page.data.loading = true;
  await page.loadData();
  assert.equal(repeatedReads, 0);
  page.data.loading = false;
  injected = null;
  await manual('b');
  fault = 'offline';
  page.onSelectAcceptMode(tap({ mode: 'manual' }));
  await confirm();
  assert.equal(page.data.acceptMode, 'auto');
  assert.ok(page.data.actionError);
  fault = null;
  for (const mode of ['manual', 'auto', 'manual']) {
    page.onSelectAcceptMode(tap({ mode }));
    await confirm();
    assert.equal(page.data.acceptMode, mode);
  }
  const { shops } = await paid();
  online({ isConnected: true });
  await until(() => !page.data.loading);
  const first = () => page.data.orders[0];
  const expand = tap({ id: first().merchantOrderId });
  page.toggleOrder(expand);
  assert.equal(page.data.expandedId, shops.mer_hot_a);
  page.toggleOrder(expand);
  assert.equal(page.data.expandedId, '');
  assert.deepEqual(page.data.orders.map(o => o.merchantOrderId), [shops.mer_hot_a]);
  assert.equal(first().items.length, 1);
  assert.ok(first().orderNo);
  assert.equal(await api('a', '/merchant/orders/' + shops.mer_hot_b + '/accept', {}, 403), 'FORBIDDEN');
  for (pause of ['capacity', 'closed', 'sold_out']) {
    await page.loadData();
    assert.equal(page.data.businessStatusLabel, { capacity: '制作容量已满', closed: '已打烊', sold_out: '商品售罄或停售' }[pause]);
  }
  pause = null;
  injected = row => { row.items[0].merchantId = 'mer_hot_b'; };
  await page.loadData();
  assert.deepEqual(page.data.orders, []);
  injected = row => {
    row.contactName = row.roomNo = row.bedLabel = row.contactPhone = 'SECRET';
    row.items[0].remark = '不要辣';
    row.kitchenStatus = 'preparing';
  };
  await page.loadData();
  assert.equal(first().canReady, true);
  assert.equal(first().items[0].remark, '不要辣');
  assert.ok(!JSON.stringify(page.data).includes('SECRET'));
  injected = null;
  await page.loadData();
  fault = 'sold_out';
  await act('accept');
  assert.match(page.data.orderError, /售罄/);
  for (const action of ['accept', 'ready']) {
    const before = first().kitchenStatus;
    fault = 'offline';
    await act(action);
    assert.equal(first().kitchenStatus, before);
    fault = null;
    await act(action);
    assert.ok(writes.at(-1));
    assert.equal(writes.at(-1), writes.at(-2));
  }
  assert.equal(first().kitchenStatus, 'ready');
  page.onOrderAction(tap({ id: first().merchantOrderId, action: 'ready' }));
  assert.ok(!modal);
  logout();
  await until(() => pending === 0);
  await login('mer_hot_b');
  assert.deepEqual(page.data.orders.map(o => o.merchantOrderId), [shops.mer_hot_b]);
  await act('reject', ' ');
  assert.match(page.data.orderError, /必填/);
  fault = 'offline';
  await act('reject', '缺货');
  assert.equal(first().kitchenStatus, 'pending');
  fault = null;
  await act('reject', '缺货');
  assert.equal(first().kitchenStatus, 'rejected');
  await w.sync();
  assert.ok(box('a').some(m => m.merchantOrderId === shops.mer_hot_a));
  assert.ok(!box('a').some(m => m.merchantOrderId === shops.mer_hot_b));
  fault = 'expired';
  await page.loadData();
  assert.deepEqual(page.data.orders, []);
  assert.match(route, /expired/);
  page.onUnload();
  fault = null;
  await login('mer_hot_b');
  assert.equal(first().kitchenStatus, 'rejected');
  logout();
  await until(() => pending === 0);
  await paid([], { channel: 'convenience', noodleQty: 2, items: [{ skuId: 'shop-noodles::普通桶', quantity: 3 }] });
  await login('mer_conv');
  assert.equal(page.data.orders.length, 1);
  assert.equal(first().items[0].noodles, 2);
  assert.equal(first().items[0].qtyText, '×3');
  assert.equal(first().kitchenStatus, 'accepted');
  fault = 'lost';
  await act('ready');
  fault = null;
  assert.equal(first().kitchenStatus, 'ready');
  logout();
  await until(() => pending === 0);
});
