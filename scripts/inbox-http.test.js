const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const auth = require('../backend/workbench/miniprogram/api/auth');
const merchant = require('../backend/workbench/miniprogram/api/merchant');
const runner = require('../backend/workbench/miniprogram/api/runner');
const admin = require('../backend/workbench/miniprogram/api/admin');
const manager = require('../backend/workbench/miniprogram/session/manager');

const pg=process.env.H404_INBOX_PG==='1'
test('Inbox Page handlers with loopback '+(pg?'PG':'Mock')+', three staff roles and customer', async t => {
  if(!pg)assert.ok(process.env.H404_MOCK_SERVER, 'Set H404_MOCK_SERVER to the archived origin/main backend/mock/server.js');
  delete process.env.H404_DB_MODE;
  process.env.H404_MOCK_HOST = '127.0.0.1';
  const db=pg?await require('../backend/db/tests/workbench_server').setup(t):null
  const server=pg?null:await require(path.resolve(process.env.H404_MOCK_SERVER)).start(0)
  let origin=pg?new URL(db.url()).origin: 'http://127.0.0.1:' + server.address().port;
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

  async function seedOrder(skuId, token, channel='hot_food') {
    const quote = await call('/checkout/quote', {
      token, body: { channel, items: [{ skuId, quantity: 2 }], addressId: 'addr_demo_001', noodleQty: 0 }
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
    const file=path.resolve(__dirname,staff?'../backend/workbench/miniprogram/pages/inbox':'../pages/inbox',q.orderId||q.threadId?'detail.js':'index.js')
    delete require.cache[file]
    require(file)
    t.after(()=>page.onUnload())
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
    const courierId=courier.id
    courier.edit({detail:{value:'待清空'}})
    await signIn('admin','adm_demo')
    assert.equal(courier.data.draft,'')
    assert.equal(courier.id,null)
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
    const chat=await mount(false,{threadId:courierId})
    chat.edit({detail:{value:'微信'}})
    await chat.send()
    assert.ok(chat.data.error)
    assert.equal(chat.data.messages.length,1)
    await send(chat,'好的')
    assert.equal(chat.data.messages.length,2)
    await list.refresh()
    assert.equal(list.data.groups.find(g=>g.id==='runner').count,0)
    const storeId=await seedOrder('sku_conv_test_750',customer,'convenience')
    await signIn('merchant','mer_conv')
    const item=(await merchant.getOrders()).data.items.find(x=>x.orderId===storeId)
    const target={orderId:storeId,role:'merchant',ref:item.merchantOrderId}
    const store=await mount(true,target)
    await send(store,'商品已备好')
    const storeThread=store.id
    list.search({detail:{value:""}})
    await list.refresh()
    assert.equal(list.data.groups.find(g=>g.id==='convenience').count,1)
    const reply=await mount(false,{threadId:storeThread})
    assert.equal(reply.data.thread.shown,'000')
    await send(reply,'谢谢')
    if(db){await db.restart();origin=new URL(db.url()).origin}
    await signIn('merchant','mer_conv')
    const inbox=await mount(true)
    assert.equal(inbox.data.groups.find(g=>g.id==='convenience').count,1)
    const reopened=await mount(true,target)
    assert.equal(reopened.id,storeThread)
    assert.deepEqual(reopened.data.messages.map(m=>m.text),['商品已备好','谢谢'])
    await inbox.refresh()
    assert.equal(inbox.data.groups.find(g=>g.id==='convenience').count,0)
    let confirm=true,toast=''
    wx.showModal=o=>o.success({confirm})
    wx.showToast=o=>{toast=o.title}
    await reply.report({currentTarget:{dataset:{seq:1}}})
    assert.equal(toast,'举报已记录')
    await signIn('admin','adm_demo')
    let page
    global.Page=def=>{page=def}
    require('../backend/workbench/miniprogram/pages/admin/reports/index')
    page.setData=v=>Object.assign(page.data,v)
    page.onLoad()
    await page.onShow()
    assert.equal(page.data.loadError,'')
    assert.equal(page.data.rows.length,1)
    assert.doesNotMatch(JSON.stringify(page.data),/商品已备好|谢谢|mer_conv|usr_customer/)
    const id=page.data.rows[0].id
    const decide=next=>page.decide({currentTarget:{dataset:{id,next}}})
    const select=status=>page.select({currentTarget:{dataset:{status}}})
    confirm=false
    await decide('reviewing')
    await page.load()
    assert.equal(page.data.rows.length,1)
    confirm=true
    await Promise.all([decide('reviewing'),decide('reviewing')])
    assert.equal(page.data.rows.length,0)
    await select('reviewing')
    assert.equal(page.data.rows[0].id,id)
    await decide('archived')
    await select('archived')
    assert.equal(page.data.rows[0].id,id)
    // A second, independent report exercises the other reviewing exit.
    toast=''
    await chat.report({currentTarget:{dataset:{seq:1}}})
    assert.equal(toast,'举报已记录')
    await select('pending')
    assert.equal(page.data.rows.length,1)
    const second=page.data.rows[0].id
    assert.notEqual(second,id)
    const move=next=>page.decide({currentTarget:{dataset:{id:second,next}}})
    await move('reviewing')
    await select('reviewing')
    assert.equal(page.data.rows[0].id,second)
    await Promise.all([move('escalated'),move('escalated')])
    await select('escalated')
    assert.deepEqual(page.data.rows.map(x=>x.id),[second])
    await select('pending')
    assert.equal(page.data.rows.length,0)
    console.log('PASS report cancel, double accept, archive, second case escalation and empty queue')
    const request=wx.request
    let reads=0,disconnect=true
    wx.request=o=>{
      if(o.url.includes('/thread-reports')){
        reads++
        if(disconnect){disconnect=false;return o.fail({errMsg:'request:fail offline'})}
      }
      return request(o)
    }
    await select('escalated')
    assert.match(page.data.loadError,/重试/)
    await page.load()
    assert.equal(page.data.rows[0].id,second)
    reads=0
    await Promise.all([select('pending'),select('pending')])
    console.log('same report queue simultaneous reads',reads)
    assert.equal(reads,1)
    wx.request=request
    // Revocation during a pending queue read must not restore stale rows.
    const pending=select('escalated')
    manager.clearLocalSession()
    await pending
    assert.equal(page.data.rows.length,0)
    assert.equal(page.data.ready,false)
    page.onUnload()
    customerAuth.clearSession()
    assert.equal(chat.data.messages.length,0)
  }finally{
    manager.clearLocalSession()
    delete global.wx
    if(server)await new Promise(resolve=>server.close(resolve))
  }
})
