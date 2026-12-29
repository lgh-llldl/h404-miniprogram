const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const auth = require('../miniprogram/api/auth');
const merchant = require('../miniprogram/api/merchant');
const runner = require('../miniprogram/api/runner');
const admin = require('../miniprogram/api/admin');
const manager = require('../miniprogram/session/manager');

test('origin/main memory Mock: five logins, protected reads and nonempty shop isolation', async () => {
  assert.ok(process.env.H404_MOCK_SERVER, 'Set H404_MOCK_SERVER to the archived origin/main backend/mock/server.js');
  delete process.env.H404_DB_MODE;
  process.env.H404_MOCK_HOST = '127.0.0.1';
  const { start } = require(path.resolve(process.env.H404_MOCK_SERVER));
  const server = await start(0);
  const origin = 'http://127.0.0.1:' + server.address().port;
  const storage = new Map();
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    request: ({ url, method, header, data, timeout, success, fail }) => {
      const target = new URL(url);
      fetch(origin + target.pathname + target.search, {
        method, headers: header,
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(timeout)
      }).then(async res => ({ statusCode: res.status, data: await res.json() })).then(success, fail);
    }
  };

  async function signIn(role, actorId) {
    const identity = { role, actorId };
    const result = await auth.workbenchLogin(identity);
    assert.equal(result.statusCode, 200);
    assert.equal(result.data.mock, true);
    const { session } = manager.establishSession(result.data, identity);
    assert.equal(session.role, role);
    assert.equal(session.actorId, actorId);
    assert.equal(session.expirySource, 'local_fallback');
    console.log(actorId + ': HTTP 200');
    return session;
  }

  async function call(endpoint, { body, token, key } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (key) headers['Idempotency-Key'] = key;
    const res = await fetch(origin + '/api/v1' + endpoint, {
      method: body ? 'POST' : 'GET', headers,
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    return { status: res.status, ...await res.json() };
  }

  async function seedOrder(skuId, token) {
    const quote = await call('/checkout/quote', {
      token, body: { channel: 'hot_food', items: [{ skuId, quantity: 2 }], addressId: 'addr_demo_001', noodleQty: 0 }
    });
    assert.equal(quote.code, 'OK', quote.message);
    const order = await call('/orders', { token, body: { quoteId: quote.data.quoteId }, key: 'order-' + skuId });
    assert.equal(order.code, 'OK', order.message);
    const orderId = order.data.orderId;
    const payment = await call('/orders/' + orderId + '/pay', {
      token, body: { payChannel: 'wechat_mock' }, key: 'pay-' + skuId
    });
    assert.equal(payment.code, 'OK', payment.message);
    const paid = await call('/mock/payments/' + payment.data.paymentId + '/succeed', { token, body: {} });
    assert.equal(paid.code, 'OK', paid.message);
    return orderId;
  }

  try {
    const customer = 'mock-customer-usr_customer_demo';
    const orders = {
      mer_hot_a: await seedOrder('sku_hot_a_800', customer),
      mer_hot_b: await seedOrder('sku_hot_b_800', customer)
    };
    await signIn('admin', 'adm_demo');
    const adminOrders = (await admin.getOrders()).data.items.map(row => row.orderId);
    for (const id of Object.values(orders)) assert.ok(adminOrders.includes(id));

    for (const [shop, order] of Object.entries(orders)) {
      const { token } = await signIn('merchant', shop);
      const peer = Object.keys(orders).find(id => id !== shop);
      assert.equal((await merchant.getSettings()).data.merchantId, shop);
      assert.deepEqual((await merchant.getOrders()).data.items.map(row => row.orderId), [order]);
      assert.equal((await call('/merchant/settings?merchantId=' + peer, { token })).data.merchantId, shop);
      assert.equal((await call('/orders/' + orders[peer], { token })).status, 403);
    }
    console.log('A/B own order visible, peer detail HTTP 403');

    for (const actorId of ['run_demo_001', 'run_demo_002']) {
      await signIn('runner', actorId);
      assert.ok(Array.isArray((await runner.getAvailableTasks()).data.items));
      await assert.rejects(admin.getOrders(), { statusCode: 403 });
    }
    for (const role of ['customer', 'merchant', 'runner', 'admin']) {
      await assert.rejects(auth.workbenchLogin({ role, actorId: 'usr_customer_demo' }), { statusCode: 403 });
    }
    const views = ['/admin/orders', '/merchant/orders', '/deliveries/available'];
    for (const view of views) {
      assert.equal((await call(view, { token: customer })).status, 403);
      assert.equal((await call(view)).status, 401);
    }
    const logout = await manager.logout();
    assert.equal(logout.localCleared, true);
    assert.equal(logout.serverLogout.supported, false);
    assert.equal(storage.size, 0);
    console.log('runner admin: HTTP 403; customer: HTTP 403; anonymous: HTTP 401; Mock logout: HTTP 404');
  } finally {
    manager.clearLocalSession();
    delete global.wx;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
