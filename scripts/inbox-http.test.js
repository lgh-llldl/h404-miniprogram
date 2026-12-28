const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const auth = require('../backend/workbench/miniprogram/api/auth');
const merchant = require('../backend/workbench/miniprogram/api/merchant');
const runner = require('../backend/workbench/miniprogram/api/runner');
const admin = require('../backend/workbench/miniprogram/api/admin');
const manager = require('../backend/workbench/miniprogram/session/manager');

test('Inbox Page handlers with loopback Mock, three staff roles and customer', async () => {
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
        signal: AbortSignal.timeout(timeout||5000)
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

  const customerAuth=require('../utils/auth')
  const customer='mock-customer-usr_customer_demo'
  wx.setNavigationBarTitle=()=>{}
  const mount=async(staff,q={})=>{
    let page
    global.Page=p=>{page=p}
    require(staff?'../backend/workbench/miniprogram/pages/inbox/page':'../pages/inbox/page')()
    page.setData=v=>Object.assign(page.data,v)
    page.onLoad(q)
    await page.onShow()
    assert.equal(page.data.error,'')
    return page
  }
  const send=async(p,value)=>{
    p.edit({detail:{value}})
    await Promise.all([p.send(),p.send()])
    assert.equal(p.data.error,'')
    assert.equal(p.data.messages.at(-1)?.text,value)
  }
  try{
    const orderId=await seedOrder('sku_hot_a_800',customer)
    await signIn('merchant','mer_hot_a')
    const row=(await merchant.getOrders()).data.items[0]
    const ref=row.merchantOrderId
    const shop=await mount(true,{role:'merchant',orderId,ref})
    await send(shop,'餐品正在准备')
    if(row.kitchenStatus==='pending')await merchant.submitOrder(ref,'accept','','test-accept-a')
    await merchant.submitOrder(ref,'ready','','test-ready-a')
    await signIn('merchant','mer_hot_b')
    assert.equal((await mount(true)).data.rows.length,0)
    await shop.refresh()
    assert.equal(shop.data.messages.length,0)
    await signIn('runner','run_demo_001')
    const task=(await runner.getAvailableTasks()).data.items[0]
    await runner.claim([task.taskId])
    const courier=await mount(true,{role:'runner',orderId,ref:task.taskId})
    await send(courier,'正在取餐')
    await signIn('admin','adm_demo')
    const support=await mount(true,{role:'support',orderId})
    await send(support,'请核对订单')
    customerAuth.saveSession({token:customer,userId:'usr_customer_demo'})
    const list=await mount(false)
    assert.equal(list.data.rows.length,3)
    if(process.env.H404_CHECK_DISPLAY==="1"){
      assert.equal(row.displayOrderNo,"500")
      assert.match(row.businessDate,/^\d{4}-\d{2}-\d{2}$/)
      for(const t of list.data.rows){
        assert.equal(t.shown,row.displayOrderNo)
        assert.equal(t.businessDate,row.businessDate)
        assert.equal(t.orderId,orderId)
      }
    }
    assert.equal(list.data.groups.find(g=>g.id==='runner').count,1)
    list.search({detail:{value:'取餐'}})
    assert.equal(list.data.matches,1)
    const chat=await mount(false,{threadId:courier.id})
    chat.edit({detail:{value:'微信'}})
    await chat.send()
    assert.ok(chat.data.error)
    assert.equal(chat.data.messages.length,1)
    await send(chat,'好的')
    assert.equal(chat.data.messages.length,2)
    await list.refresh()
    assert.equal(list.data.groups.find(g=>g.id==='runner').count,0)
    customerAuth.clearSession()
    assert.equal(chat.data.messages.length,0)
  }finally{
    manager.clearLocalSession()
    delete global.wx
    await new Promise(resolve=>server.close(resolve))
  }
})
