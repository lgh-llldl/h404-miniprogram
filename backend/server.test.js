const {test,beforeEach,afterEach} = require('node:test')
const assert = require('node:assert/strict')
const server = require('./server')
let app,base
beforeEach(async () => {
  app = server()
  if (process.env.TEST_TCP) await new Promise((resolve,reject) => app.once("error",reject).listen(0,'127.0.0.1',resolve))
  base = process.env.TEST_TCP ? "http://127.0.0.1:"+app.address().port : ""
})
afterEach(() => app.close())
async function call(token,path,body,status=200) {
  const res = await request(base+'/'+path,{headers:{Authorization:'Bearer '+token},
    method:body?'POST':'GET',body:JSON.stringify(body)})
  assert.equal(res.status,status,token+' '+path)
  return res.json()
}
const address = {area:'东区',dorm:'秘密宿舍',bed:'秘密床位',phone:'13800000000'}
const line = (id,price) => ({id,price,qty:1})
const chicken = line('solo',1099), pizza = line('pizza',2500), snack = line('snack',600)
const cart = (...items) => ({items,address,amount:items.reduce((n,i)=>n+i.price*i.qty,0)})
const customer = 'customer', admin = 'admin', runner = 'runner', sim = 'simulator'
const path = o => 'orders/'+o.id
const act = (user,o,action,b={},status) => call(user,path(o)+'/'+action,b,status)
const pay = (o,status) => act(o.customer,o,'notify',o.payment,status)
const paid = async (...items) => pay(await call(items.length>1?sim:customer,'orders',cart(...items)))
const list = user => call(user,'orders')
const events = user => call(user,'events')
const assign = o => act(admin,o,'assign',{runner})
const pickup = (o,p,status) => act(runner,o,'pickup',{store:p.store},status)

test('A1 concurrent isolation, pricing, private fields and action scope',async () => {
  await call('fake','orders',undefined,401)
  await call(customer,'orders',cart(line('solo',1)),400)
  await call(customer,'orders',{...cart(chicken),amount:1},400)
  const orders = await Promise.all([chicken,pizza,snack].map(i=>paid(i)))
  for (const [i,o] of orders.entries()) {
    const user = 'merchant'+(i+1)
    const p = o.parts[0]
    assert.deepEqual(await list(user),[p])
    assert.deepEqual(await call(user,path(p)),p)
    assert.doesNotMatch(JSON.stringify(p),/秘密|13800000000|address/)
    assert.deepEqual((await events(user)).map(e=>e.id),[p.id])
    const foreign = orders[(i+2)%orders.length].parts[0]
    await call(user,path(foreign),undefined,404)
    await act(user,foreign,'accept',{},404)
    await act(user,foreign,'reject',{},404)
    await call('customer2',path(o),undefined,404)
    await act('customer2',o,'report',{kind:'wrong'},404)
  }
  assert.deepEqual(await list('customer2'),[])
  assert.deepEqual(await events('customer2'),[])
  assert.equal((await call(admin,'pending')).length,3)
  await call('merchant1','pending',undefined,403)
})

test('A2 runner previews, assignment, details and mutation',async () => {
  const o = await paid(chicken)
  assert.deepEqual(Object.keys((await list(runner))[0]).sort(),['area','id','pickups'])
  await call(runner,path(o),undefined,404)
  await pickup(o,o.parts[0],403)
  await act(runner,o,'assign',{runner},403)
  await assign(o)
  assert.deepEqual((await call(runner,path(o))).address,address)
  assert.deepEqual(await list('runner2'),[])
  await call('runner2',path(o),undefined,404)
  await act('runner2',o,'deliver',{},404)
  assert.deepEqual(await events('runner2'),[])
  const other = await paid(snack)
  await act(admin,other,'assign',{runner:'runner2'})
  assert.deepEqual((await list(runner)).map(x=>x.id),[o.id])
})

test('A3 duplicate callbacks and actions, live stream and audit',async () => {
  const o = await call(customer,'orders',cart(chicken))
  const p = o.parts[0]
  const m = 'merchant1'
  await act(customer,o,'notify',{id:o.id,amount:1},400)
  assert.deepEqual(await list(m),[])
  assert.deepEqual(await events(m),[])
  const stream = await request(base+'/stream',{headers:{Authorization:'Bearer merchant1'}})
  const reader = stream.body.getReader()
  await reader.read()
  await paid(pizza)
  await Promise.all([pay(o),pay(o)])
  const alerts = await events(m)
  assert.equal(alerts.length,1)
  assert.equal(alerts[0].type,'accept_required')
  assert.equal(new TextDecoder().decode((await reader.read()).value),'data: '+JSON.stringify(alerts[0])+'\n\n')
  await reader.cancel()
  await assign(o)
  for (let n=0;n<2;n++) await act(m,p,'accept')
  await pickup(o,p,409)
  await act(m,p,'ready')
  for (let n=0;n<2;n++) await pickup(o,p)
  await pay(o)
  assert.equal((await call(customer,path(o))).state,'delivering')
  const audit = await call(admin,'audit')
  for (const action of ['notify','accept','pickup'])
    assert.equal(audit.filter(a=>a.type===action && a.target.order===o.id).length,1)
})

test('A4 catch-up cursor, customer progress and all ticket types',async () => {
  const m = 'merchant1'
  const first = await paid(chicken)
  const cursor = (await events(m))[0].seq
  const o = await paid(chicken)
  const [missed] = await call(m,'events?after='+cursor)
  assert.equal(missed.id,o.parts[0].id)
  const detail = () => call(customer,path(o))
  for (const [action,state] of [['accept','accepted'],['ready','ready']]) {
    await act(m,missed,action)
    assert.equal((await detail()).state,state)
  }
  assert.deepEqual(await call(admin,'pending'),first.parts)
  await assign(o)
  await pickup(o,o.parts[0])
  await act(runner,o,'deliver')
  assert.equal((await detail()).state,'delivered')
  for (const kind of ['wrong','missing','overtime']) {
    const t = (await act(customer,o,'report',{kind})).tickets.at(-1)
    assert.equal(t.state,'open')
    await act(admin,o,'reply',{ticket:t.id,reply:'已处理'})
    assert.deepEqual((await detail()).tickets.at(-1),{...t,state:'handled',reply:'已处理'})
  }
  assert.equal((await list(m)).find(p=>p.id===missed.id).tickets,undefined)
})

test('A5 dynamic staff, ownership, closure and immutable snapshots',async () => {
  await call(customer,'stores',{name:'test'},403)
  const store = await call(admin,'stores',{name:'第四店'})
  const url = 'stores/'+store.id
  const staff = await call(admin,url+'/staff',{name:'staff'})
  const old = await paid(snack)
  await call(admin,'products',{...snack,store:store.id,name:'新品',price:900,main:false})
  assert.deepEqual(await list('merchant3'),old.parts)
  await call(admin,url,{open:false})
  const item = line('snack',900)
  await call(customer,'orders',cart(item),400)
  await call(admin,url,{open:true})
  const o = await paid(item)
  assert.deepEqual(await list(staff.token),o.parts)
  assert.equal((await act(staff.token,o.parts[0],'accept')).state,'accepted')
})

test('A5 simulated pizza plus snack and independent pickup gates',async () => {
  await call(customer,'orders',cart(pizza,snack),403)
  const o = await paid(pizza,snack)
  await assign(o)
  for (const [i,p] of o.parts.entries()) {
    const m = 'merchant'+(i+2)
    assert.deepEqual(await list(m),[p])
    await act(m,p,'accept')
    await act(m,p,'ready')
  }
  assert.deepEqual((await list(runner))[0].pickups.map(p=>p.state),['ready','ready'])
  await pickup(o,o.parts[0])
  await act(runner,o,'deliver',{},409)
  await pickup(o,o.parts[1])
  await act(runner,o,'deliver')
  assert.equal((await call(sim,path(o))).state,'delivered')
})

test('main rejection blocks partial delivery and requires finance',async () => {
  const o = await paid(pizza,snack)
  await assign(o)
  await act('merchant3',o.parts[1],'accept')
  await act('merchant3',o.parts[1],'ready')
  await pickup(o,o.parts[1],409)
  await act('merchant2',o.parts[0],'reject')
  assert.equal((await list('merchant3'))[0].state,'cancelled')
  await act(runner,o,'deliver',{},404)
  await act(admin,o,'refund',{},403)
  await act('finance',o,'refund')
  await pay(o,400)
  assert.equal((await call(sim,path(o))).payment.state,'refunded')
})

// Exercise the same HTTP handler in environments that deny bind(2).
function request(url,options) {
  if (process.env.TEST_TCP) return fetch(url,options)
  const {Readable,PassThrough} = require('node:stream')
  const req = Object.assign(Readable.from([options.body || '']),{
    method:options.method || 'GET',url,headers:{authorization:options.headers.Authorization}
  })
  return new Promise(resolve => {
    const res = new PassThrough()
    res.statusCode = 200
    res.setHeader = () => {}
    res.writeHead = status => resolve(new Response(Readable.toWeb(res),{status}))
    res.once('finish',()=>resolve(new Response(res.read(),{status:res.statusCode})))
    app.emit('request',req,res)
  })
}

test('disk restart preserves pending queue, payment deduplication and missed events',async t => {
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(require('node:os').tmpdir()+'/h404-')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  async function restart() {
    await new Promise(resolve=>app.close(()=>resolve()))
    app = server(dir+'/demo.sqlite')
    if (process.env.TEST_TCP) {
      await new Promise((resolve,reject)=>app.once('error',reject).listen(0,'127.0.0.1',resolve))
      base = 'http://127.0.0.1:'+app.address().port
    }
  }
  await restart()
  const o = await paid(snack)
  await restart()
  await pay(o)
  assert.deepEqual(await call(admin,'pending'),o.parts)
  assert.equal((await events('merchant3')).length,1)
})

test('checkout coupon, packing, privacy, ticket note and staff lookup',async () => {
  const data = {...cart(chicken),coupon:'c2',note:'秘密宿舍',packs:['酱料分装']}
  await call(customer,'orders',data,400)
  const o = await pay(await call(customer,'orders',{...data,amount:899}))
  assert.equal(o.payment.amount,899)
  assert.deepEqual(o.parts[0].packs,data.packs)
  assert.doesNotMatch(JSON.stringify(await list('merchant1')),/秘密/)
  const staff = await call(admin,'stores/s1/staff',{name:'新员工'})
  const me = await call(staff.token,'me')
  assert.deepEqual(me,{id:staff.id,name:staff.name,role:'merchant',store:'s1'})
  await act(customer,o,'report',{kind:'wrong',note:'x'.repeat(121)},400)
  await act(customer,o,'report',{kind:'wrong',note:'错餐说明'})
  assert.equal((await list(admin))[0].tickets[0].note,'错餐说明')
})

test('demo script and mini program page handlers through HTTP handler',async t => {
  const original = global.fetch
  const storage = {}
  const pending = new Set()
  const send = (url,opts)=>request(base+new URL(url).pathname+new URL(url).search,opts)
  if (!process.env.TEST_TCP) global.fetch = send
  t.after(()=>{global.fetch=original; delete global.Page; delete global.wx})
  if (!process.env.TEST_TCP) await require('../scripts/demo-orders').main()
  else { await paid(chicken); await paid(pizza,snack) }
  global.wx = {
    getStorageSync:k=>storage[k],setStorageSync:(k,v)=>{storage[k]=v},
    showToast(){},showModal:opts=>opts.success({confirm:true}),
    request(opts) {
      const job = send(opts.url,{method:opts.method,headers:opts.header,body:JSON.stringify(opts.data)})
        .then(async res=>opts.success({statusCode:res.status,data:await res.json()}))
      pending.add(job)
      job.then(()=>pending.delete(job))
    }
  }
  async function drain() {
    do {
      await Promise.all(pending)
      await new Promise(resolve=>setImmediate(resolve))
    } while (pending.size)
  }
  function page(path) {
    let p
    global.Page = def=>{ p=def }
    require('../'+path)
    p.setData = fields=>Object.assign(p.data,fields)
    return p
  }
  const tap = dataset=>({currentTarget:{dataset}})
  const desk = page('demo/admin/index')
  const m = page('demo/merchant/index')
  const r = page('demo/runner/index')
  const detail = page('pages/order-detail/order-detail')
  const catalog = page('demo/orders/index')
  const finance = page('demo/finance/index')
  const [o] = await list(sim)
  const id = o.id
  detail.onLoad({id,token:sim})
  await desk.refreshAll()
  assert.equal(desk.data.kpi.pending,3)
  desk.assignRunner(tap({id,runner}))
  await drain()
  for (const action of ['acceptPart','readyPart']) {
    for (const [i,p] of o.parts.entries()) {
      m.applyToken('merchant'+(i+2))
      await drain()
      assert.deepEqual(m.data.parts.map(x=>x.id),[p.id])
      m[action](tap({id:p.id}))
      await drain()
    }
    detail.load()
    await drain()
    assert.equal(detail.data.order.state,action==='acceptPart'?'accepted':'ready')
  }
  await r.refresh()
  for (const p of r.data.myOrders[0].pickups) {
    assert.ok(p.canPickup)
    r.pickupStore(tap({id,store:p.store,can:true}))
    await drain()
  }
  assert.ok(r.data.myOrders[0].canDeliver)
  r.deliverOrder(tap({id}))
  await drain()
  detail.load()
  await drain()
  assert.equal(detail.data.order.state,'delivered')
  detail.setData({issueText:'少了一份'})
  detail.reportMissing()
  await drain()
  const tid = detail.data.tickets[0].id
  desk.data.replyDrafts[tid]='已跟进'
  desk.sendReply(tap({oid:id,tid}))
  await drain()
  detail.poll()
  await drain()
  assert.equal(detail.data.tickets[0].reply,'已跟进')
  catalog.onLoad({sim:'1'})
  await catalog.catalog()
  catalog.choose({detail:{value:['pizza','snack']}})
  await catalog.buy()
  await drain()
  const second = catalog.data.orders[0]
  assert.notEqual(second.id,id)
  m.applyToken('merchant2')
  await drain()
  m.rejectPart(tap({id:second.parts.find(p=>p.store==='s2').id}))
  await drain()
  await finance.refresh()
  assert.equal(finance.data.pendingCount,1)
  finance.refundOrder(tap({id:second.id}))
  await drain()
  assert.equal((await call(sim,path(second))).payment.state,'refunded')
  // Pin the kitchen to business hours for the checkout UI only.
  t.mock.method(require('../utils/hours'),'isOpen',()=>true)
  const checkout = page('pages/checkout/checkout')
  const orders = page('pages/orders/orders')
  const cartState = {cart:[{id:'solo',num:1,price:10.99}],address}
  global.getApp = ()=>({globalData:cartState,saveCart:cart=>{cartState.cart=cart}})
  t.after(()=>{delete global.getApp; delete require.cache[require.resolve('../pages/checkout/checkout')]})
  storage.h404_selected_coupon = 'c2'
  let redirect
  wx.redirectTo = opts=>{redirect=opts.url}
  const connected = wx.request
  wx.request = opts=>opts.fail()
  wx.showModal = ()=>{}
  checkout.doPay()
  assert.equal(cartState.cart.length,1)
  assert.equal(redirect,undefined)
  wx.request = connected
  checkout.doPay()
  await drain()
  assert.equal(cartState.cart.length,0)
  orders.refresh()
  await drain()
  const latest = orders.data.orders[0]
  assert.equal(latest.total,'8.99')
  assert.equal(latest.state,'pending')
  assert.ok(redirect.includes(latest.id))
})

const sync = (user,after=0) => call(user,'workbench/sync?after='+after)
const wb = (user,o,action,body={},status) => call(user,'workbench/'+path(o)+'/'+action,body,status)
const sent = (type,channel='wecom') => app.adapters[channel].sent.filter(m=>m.type===type)
async function clock(options={},file) {
  await new Promise(resolve=>app.close(resolve))
  let time = 0
  app = server(file,{now:()=>time,...options})
  if (process.env.TEST_TCP) {
    await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
    base = 'http://127.0.0.1:'+app.address().port
  }
  return ms => { time += ms; app.tick() }
}

test('deadlines, deduplication, acknowledgement and fallback',async()=>{
  const tick = await clock()
  const o = await paid(pizza,snack)
  await pay(o)
  await assign(o)
  await assign(o)
  assert.equal(sent('paid').length,1)
  assert.equal(sent('dispatch').length,1)
  assert.deepEqual(sent('new').map(m=>m.id),o.parts.map(p=>p.id))
  tick(59999)
  assert.equal(sent('remind').length,0)
  assert.equal(sent('runner_timeout').length,0)
  tick(1)
  tick(0)
  assert.equal(sent('remind').length,2)
  const [alert] = (await sync(admin)).alerts
  assert.equal(alert.type,'runner_timeout')
  const ack = 'workbench/alerts/'+alert.seq+'/ack'
  await call(runner,ack,{},403)
  await call(admin,ack,{})
  await wb('merchant2',o.parts[0],'accept')
  tick(59999)
  assert.equal(sent('merchant_timeout').length,0)
  tick(1)
  assert.deepEqual(sent('merchant_timeout').map(m=>m.part),[o.parts[1].id])
  assert.equal(sent('fallback','sms').length,0)
  tick(60000)
  tick(10000)
  assert.equal(sent('fallback','sms').length,1)
  assert.equal(sent('remind').length,2)
})

test('role-scoped reconnect, link checks, withdrawal and confirmation',async()=>{
  const tick = await clock()
  const users = [admin,'merchant1',runner]
  await paid(snack)
  const cursors = await Promise.all(users.map(async u=>(await sync(u)).cursor))
  const o = await paid(chicken)
  const detail = 'workbench/'+path(o)
  const part = 'workbench/'+path(o.parts[0])
  await call('bad',detail,undefined,401)
  for (const u of [customer,'finance']) await call(u,'workbench/sync',undefined,403)
  await call(customer,part,undefined,403)
  await call('merchant2',part,undefined,404)
  await call('merchant1',detail,undefined,404)
  await call(runner,detail,undefined,404)
  assert.deepEqual((await sync(runner)).orders,[])
  await wb(admin,o,'assign',{runner})
  for (const [i,u] of users.entries()) {
    const data = await sync(u,cursors[i])
    assert.equal(data.messages.length,1)
    const link = new URL(data.messages[0].link,'http://localhost')
    const id = link.searchParams.get('id')
    assert.ok(data.orders.some(r=>r.id===id))
    assert.equal((await call(u,'workbench/orders/'+id)).id,id)
    assert.deepEqual((await sync(u,data.cursor)).messages,[])
  }
  const link = sent('dispatch')[0].link.slice(1)
  await call(customer,link,undefined,403)
  await call(runner,link)
  const loggedOut = await request(base+'/'+link,{headers:{}})
  assert.equal(loggedOut.status,401)
  assert.match(await loggedOut.text(),/H404/)
  await wb(admin,o,'reassign',{runner:'runner2',version:1})
  await call(runner,link,undefined,404)
  await call(runner,detail,undefined,404)
  await wb(runner,o,'confirm',{},404)
  assert.deepEqual((await sync(runner)).messages.map(m=>m.type),['withdraw'])
  assert.equal(sent('withdraw')[0].to,runner)
  const confirmed = await wb('runner2',o,'confirm')
  assert.ok(confirmed.confirmed)
  assert.equal(confirmed.pickups[0].store,'s1')
  tick(60000)
  assert.equal(sent('runner_timeout').length,0)
  await wb(admin,o,'cancel')
  assert.equal(sent('stop')[0].to,'runner2')
  tick(120000)
  assert.ok(sent('merchant_timeout').every(m=>m.id!==o.id))
})

test('durable outbox retries after restart and escalates exactly once',async t=>{
  const fs = require('node:fs')
  const dir = fs.mkdtempSync(require('node:os').tmpdir()+'/h404-')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file = dir+'/retry.sqlite'
  await clock({},file)
  app.adapters.wecom.failures = 2
  await paid(chicken)
  assert.equal(app.adapters.wecom.sent.length,0)
  const tick = await clock({},file)
  app.adapters.wecom.failures = 1
  tick(4999)
  assert.equal(app.adapters.wecom.attempts.length,0)
  tick(1)
  assert.equal(sent('new').length,1)
  app.adapters.wecom.failures = 1
  tick(5000)
  tick(5000)
  assert.equal(sent('fallback','sms').length,1)
  assert.equal(sent('fallback','sms')[0].reason,'paid')
  assert.equal((await sync(admin)).fallbacks[0].status,'sent')
  assert.deepEqual((await sync('merchant1')).fallbacks,[])
})

test('no duty, rejection, refund and customer opt-in',async()=>{
  const tick = await clock()
  await call('merchant1','duty',{enabled:false})
  await call(customer,'subscription',{enabled:true})
  const o = await paid(chicken)
  assert.equal(sent('no_staff').length,1)
  assert.equal(sent('new').length,0)
  await act('merchant1',o.parts[0],'reject')
  assert.equal(sent('rejected').length,1)
  await act('finance',o,'refund')
  assert.deepEqual(app.adapters.wechat_subscribe.sent.map(m=>m.type),['cancelled','refunded'])
  tick(120000)
  assert.equal(sent('remind').length,0)
  assert.equal(sent('merchant_timeout').length,0)
})

test('delivery replay, authorization and missing template',async()=>{
  for (const [enabled,templates,count] of [[false,undefined,0],[true,{},0],[true,undefined,1]]) {
    await clock({templates})
    await call(customer,'subscription',{enabled})
    const o = await paid(chicken)
    await assign(o)
    await act('merchant1',o.parts[0],'accept')
    await act('merchant1',o.parts[0],'ready')
    await pickup(o,o.parts[0])
    await wb(runner,o,'deliver')
    await wb(runner,o,'deliver',{},404)
    assert.equal((await call(customer,path(o))).state,'delivered')
    assert.equal(sent('delivered','wechat_subscribe').length,count)
  }
})

test('customer pages have no workbench entry and use shared orders',()=>{
  const fs = require('node:fs')
  const pages = __dirname+'/../pages'
  for (const file of fs.readdirSync(pages,{recursive:true}).filter(f=>/\.(js|wxml)$/.test(f)))
    assert.doesNotMatch(fs.readFileSync(pages+'/'+file,'utf8'),/工作台|workbench|demo\/hub|goHub/i)
  assert.match(fs.readFileSync(pages+'/orders/orders.js','utf8'),/\/orders/)
})

test('workbench script against handler with simulated DOM, reconnect and revoked link',async()=>{
  const vm = require('node:vm')
  class Element {
    children = []
    append(child) { this.children.push(child) }
    replaceChildren() { this.children = [] }
    get childElementCount() { return this.children.length }
    querySelector(name) { return query(name) }
    showModal() { this.open = true }
    close() { this.open = false }
    get content() { return [this.textContent,...this.children.map(c=>c.content)].join(' ') }
  }
  const nodes = new Map()
  function query(name) {
    if (!nodes.has(name)) nodes.set(name,new Element())
    return nodes.get(name)
  }
  let disconnected = false
  const context = vm.createContext({
    document:{querySelector:query,createElement:()=>new Element()},
    location:{search:''}, URLSearchParams, AbortSignal, setInterval(){},
    fetch:(url,options)=>{
      if (disconnected) throw Error('offline')
      return request(base+url,options)
    }
  })
  vm.runInContext(require('node:fs').readFileSync(__dirname+'/workbench/app.js','utf8'),context)
  const run = code=>vm.runInContext(code,context)
  const open = user=>run("token='"+user+"'; previous=''; cursor=0; refresh()")
  await open(customer)
  assert.match(query('main').content,/HTTP 403/)
  await open('merchant1')
  disconnected = true
  await run('refresh()')
  const order = await paid(chicken)
  disconnected = false
  await run('refresh()')
  assert.match(query('#notice').textContent,/断线补单/)
  assert.equal(query('#ring').hidden,false)
  assert.equal(query('dialog').open,true)
  await act('merchant1',order.parts[0],'accept')
  await run('refresh()')
  assert.equal(query('#ring').hidden,true)
  assert.equal(query('dialog').open,false)
  await open(admin)
  assert.match(query('main').content,/派给骑手/)
  await assign(order)
  context.location.search = '?role=runner&id='+order.id
  context.orderId = order.id
  run('target=orderId')
  await open(runner)
  assert.match(query('main').content,/确认配送/)
  await wb(admin,order,'reassign',{runner:'runner2',version:1})
  await run('refresh()')
  assert.match(query('main').content,/HTTP 404/)
  assert.doesNotMatch(query('main').content,/秘密/)
})
