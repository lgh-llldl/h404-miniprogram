const http = require('node:http')
const { DatabaseSync } = require('node:sqlite')
const { randomUUID: uuid } = require('node:crypto')
const { COUPONS } = require('../data/coupons')
const { categories, packagingOptions } = require('../data/menu')
const { mock } = require('./payment')

const {notifications,mocks} = require('./notifications')
const assets = new Map(['index.html','app.js','style.css'].map((file,i) =>
  ['/workbench/'+(i ? file : ''), [['text/html','text/javascript','text/css'][i],require('node:fs').readFileSync(__dirname+'/workbench/'+file)]]))

function seed() {
  const stores = ['炸鸡店','披萨店','小吃店'].map((name,i) => ({ id:'s'+(i+1), name, open:true }))
  const menu = categories.flatMap(c => c.foods.map(f => ({
    id:f.id, name:f.name, price:Math.round(f.price*100), store:'s1', main:false
  })))
  const products = [...new Map(menu.map(p => [p.id,p])).values()]
  products.push({id:'pizza',name:'披萨',price:2500,store:'s2',main:true},
    {id:'snack',name:'小吃',price:600,store:'s3',main:false})
  const users = ['customer','customer2','admin','finance','runner','runner2'].map(token =>
    ({token,id:token,role:token.replace(/2$/,'')}))
  stores.forEach((s,i) => users.push({token:'merchant'+(i+1),id:uuid(),role:'merchant',store:s.id}))
  return {stores, products, users, orders:[], events:[], audit:[]}
}

function check(ok, status=400) {
  if (!ok) throw Object.assign(new Error('request rejected'), {status})
}
const valid = s => typeof s === 'string' && s.trim() && s.length <= 120
const find = (rows,id) => rows.find(r => r.id === id)
const active = o => ['pending','accepted','ready','delivering'].includes(o.state)

function visible(o,u) {
  if (u.role === 'admin' || (u.role === 'customer' && o.customer === u.id)) return o
  if (u.role === 'finance') return {id:o.id,state:o.state,payment:o.payment}
  if (u.role === 'merchant' && o.state !== 'unpaid') return o.parts.find(p => p.store === u.store)
  if (u.role === 'runner' && active(o)) {
    const pickups = o.parts.map(({store,name,state,picked}) => ({store,name,state,picked}))
    if (!o.runner) return {id:o.id,area:o.address.area,pickups}
    if (o.runner === u.id) return {id:o.id,pickups,confirmed:!!o.confirmed,address:o.address,state:o.state}
  }
}
function feed(db,u,after) {
  return db.events.filter(e => e.seq > after && e.user === u.id).map(({seq,id,type}) => ({seq,id,type}))
}

function route(db,u,method,url,b,service) {
  if (url.pathname.startsWith('/workbench/')) {
    check(['merchant','runner','admin'].includes(u.role),403)
    const [, ,resource,id,action,extra] = url.pathname.split('/')
    check(extra === undefined,404)
    if (url.searchParams.has('role')) check(url.searchParams.get('role') === u.role,403)
    const rows = db.orders.map(o => visible(o,u)).filter(r => r && (u.role !== 'runner' || r.address))
    if (resource === 'sync' && !id && method === 'GET') {
      const after = Number(url.searchParams.get('after'))
      check(Number.isSafeInteger(after) && after >= 0)
      const messages = db.outbox.filter(m => m.to === u.id && m.channel === 'wecom' &&
        (u.role !== 'runner' || ['withdraw','stop'].includes(m.type) || rows.some(r=>r.id===m.id)))
      return {role:u.role,store:u.store,orders:rows,
        fallbacks:db.outbox.filter(m=>m.to===u.id && m.channel==='sms').map(({source,status,reason,id})=>({source,status,reason,id})),
        cursor:db.outbox.length,
        messages:messages.filter(m=>m.seq>after).map(m=>({...m,popup:!m.ack && !service.obsolete(m)})),
        alerts:messages.filter(m=>m.urgent && !m.ack)}
    }
    if (resource === 'alerts' && action === 'ack' && method === 'POST') {
      check(u.role === 'admin',403)
      const m = db.outbox.find(m => String(m.seq) === id && m.urgent && m.to === u.id)
      check(m,404)
      m.ack = true
      return m
    }
    check(resource === 'orders' && find(rows,id),404)
    if (method === 'GET' && !action) return find(rows,id)
    check(method === 'POST' && ['assign','reassign','confirm','pickup','deliver','accept','reject','ready','cancel'].includes(action),404)
    url.pathname = '/orders/'+id+'/'+action
  }
  const [,resource,id,action,extra] = url.pathname.split('/')
  const role = r => check(u.role === r,403)
  const audit = (type,target) => db.audit.push({actor:u.id,type,target,time:Date.now()})
  check(extra === undefined,404)
  if (method === 'GET') {
    if (resource === 'me') return {id:u.id,name:u.name || u.id,role:u.role,store:u.store}
    if (resource === 'events') return feed(db,u,Number(url.searchParams.get('after')))
    if (resource === 'catalog') return {stores:db.stores,products:db.products}
    if (resource === 'audit') { role('admin'); return db.audit }
    if (resource === 'pending') {
      role('admin')
      return db.orders.flatMap(o => o.parts.filter(p => p.state === 'pending'))
    }
    if (resource === 'orders') {
      const list = db.orders.map(o => visible(o,u)).filter(Boolean)
      if (!id) return list
      const row = find(list,id)
      check(row && !(u.role === 'runner' && !row.address),404)
      return row
    }
  }
  check(method === 'POST' && b && typeof b === 'object',400)
  if (resource === 'subscription' || resource === 'duty') {
    const field = resource === 'subscription' ? 'subscribed' : 'duty'
    role(field === 'duty' ? 'merchant' : 'customer')
    check(typeof b.enabled === 'boolean')
    u[field] = b.enabled
    return {enabled:b.enabled}
  }
  if (resource === 'stores' || resource === 'products') {
    role('admin')
    const store = find(db.stores,resource === 'stores' ? id : b.store)
    if (resource === 'products') {
      check(store && valid(b.id) && valid(b.name) && Number.isInteger(b.price) &&
        b.price > 0 && b.price <= 1000000 && typeof b.main === 'boolean')
      const product = {id:b.id,name:b.name,store:b.store,price:b.price,main:b.main}
      db.products = db.products.filter(p => p.id !== b.id).concat(product)
      audit('product',product)
      return product
    }
    if (!id) {
      check(valid(b.name))
      const row = {id:uuid(),name:b.name,open:true}
      db.stores.push(row)
      audit('createStore',row.id)
      return row
    }
    check(store,404)
    if (action === 'staff') {
      check(valid(b.name))
      const staff = {id:uuid(),token:uuid(),name:b.name,role:'merchant',store:id}
      db.users.push(staff)
      audit('bind',{store:id,staff:staff.id})
      return staff
    }
    check(typeof b.open === 'boolean')
    store.open = b.open
    audit('open',{id,open:b.open})
    return store
  }
  check(resource === 'orders',404)
  if (!id) {
    role('customer')
    const {items,address,amount} = b
    check(Array.isArray(items) && items.length && items.length <= 100 &&
      ['东区','西区'].includes(address?.area) && valid(address.dorm) &&
      valid(address.bed) && typeof address.phone === 'string' && /^1\d{10}$/.test(address.phone))
    const order = uuid()
    const parts = []
    for (const line of items) {
      const p = find(db.products,line?.id)
      const store = find(db.stores,p?.store)
      check(store?.open && p.price === line.price && Number.isInteger(line.qty) &&
        line.qty > 0 && line.qty <= 99)
      let part = parts.find(s => s.store === store.id)
      if (!part) {
        part = {id:uuid(),store:store.id,name:store.name,items:[],amount:0,state:'unpaid',picked:false}
        parts.push(part)
      }
      part.items.push({...p,qty:line.qty})
      part.amount += p.price * line.qty
    }
    const {coupon='',note='',packs=[]} = b
    const offer = find(COUPONS,coupon)
    check((coupon === '' || offer) && (note === '' || valid(note)))
    check(Array.isArray(packs) && packs.length <= packagingOptions.length &&
      packs.every(label => packagingOptions.some(p => p.label === label)))
    for (const p of parts) p.packs = packs
    const subtotal = parts.reduce((n,p) => n+p.amount,0)
    const discount = Math.min(subtotal,Math.round((offer?.off || 0)*100))
    check(amount === subtotal-discount)
    check(parts.length === 1 || u.id === 'simulator',403)
    const {area,dorm,bed,phone} = address
    const row = {id:order,customer:u.id,simulation:u.id === 'simulator',address:{area,dorm,bed,phone},
      parts,note,coupon,discount,payment:mock.createPayment(order,amount),state:'unpaid',tickets:[]}
    db.orders.push(row)
    audit('create',order)
    return row
  }
  const merchant = u.role === 'merchant'
  const o = merchant ? db.orders.find(x => x.parts.some(p => p.id === id && p.store === u.store))
    : find(db.orders,id)
  check(o && visible(o,u),404)
  const part = find(o.parts,id)
  const requireState = ok => check(ok,409)
  const previous = o.runner
  let alert = false
  switch (action) {
    case 'notify':
      role('customer')
      check(mock.notify(o.payment,b))
      if (o.state !== 'unpaid') return o
      o.state = 'pending'
      o.parts.forEach(p => p.state = 'pending')
      alert = true
      break
    case 'accept':
    case 'reject':
    case 'ready':
      role('merchant')
      if (action === 'accept' && ['accepted','ready'].includes(part.state)) return part
      requireState(part.state === (action === 'ready' ? 'accepted' : 'pending'))
      if (action === 'reject') {
        o.state = 'refund_pending'
        o.parts.forEach(p => p.state = p === part ? 'rejected' : 'cancelled')
      } else {
        part.state = action === 'accept' ? 'accepted' : 'ready'
        o.state = o.parts.some(p => p.state === 'pending') ? 'pending'
          : o.parts.every(p => p.state === 'ready') ? 'ready' : 'accepted'
      }
      break
    case 'refund':
      role('finance')
      requireState(o.state === 'refund_pending')
      mock.refund(o.payment)
      o.state = 'refunded'
      break
    case 'cancel':
      role('admin')
      requireState(active(o))
      o.state = 'refund_pending'
      o.parts.forEach(p => p.state = 'cancelled')
      break
    case 'confirm':
      role('runner')
      check(o.runner === u.id,403)
      if (o.confirmed) return visible(o,u)
      o.confirmed = true
      break
    case 'reassign':
    case 'assign':
      role('admin')
      requireState(active(o))
      if (o.runner && o.runner === b.runner) return o
      requireState(action === 'assign' ? !o.runner : o.runner && b.version === o.version)
      check(db.users.some(x => x.role === 'runner' && x.id === b.runner))
      o.runner = b.runner
      break
    case 'pickup':
    case 'deliver': {
      role('runner')
      check(o.runner === u.id,403)
      requireState(active(o))
      if (action === 'pickup') {
        const p = o.parts.find(x => x.store === b.store)
        requireState(p?.state === 'ready' && o.state !== 'pending')
        if (p.picked) return visible(o,u)
        o.confirmed = true
        p.picked = true
        if (o.parts.every(x => x.picked)) o.state = 'delivering'
      } else {
        requireState(o.state === 'delivering')
        o.state = 'delivered'
        o.parts.forEach(p => p.state = 'delivered')
      }
      break
    }
    case 'report':
      role('customer')
      check(['wrong','missing','overtime'].includes(b.kind) && o.state !== 'unpaid')
      check(b.note === undefined || valid(b.note))
      o.tickets.push({id:uuid(),kind:b.kind,state:'open',note:b.note})
      break
    case 'reply': {
      role('admin')
      const t = find(o.tickets,b.ticket)
      check(t && valid(b.reply))
      Object.assign(t,{state:'handled',reply:b.reply})
      break
    }
    default: check(false,404)
  }
  service.change(o,action,part,previous)
  audit(action,{order:o.id,part:part?.id,store:b.store,runner:o.runner,ticket:b.ticket})
  for (const user of db.users) {
    const row = visible(o,user)
    if (!row || (user.role === 'merchant' && (['report','reply','assign'].includes(action) ||
      (part && action !== 'reject' && row.id !== id) || (action === 'pickup' && row.store !== b.store)))) continue
    if (user.role === 'runner' && (o.runner !== user.id || ['report','reply'].includes(action))) continue
    db.events.push({seq:db.events.length+1,user:user.id,id:row.id,
      type:user.role === 'merchant' && alert ? 'accept_required' : 'refresh'})
  }
  return visible(o,u) || {id,state:o.state}
}

function server(path=':memory:',{now=Date.now,adapters=mocks(),templates={
  delivered:'mock-delivery',cancelled:'mock-cancel',refunded:'mock-refund'
}}={}) {
  const sql = new DatabaseSync(path)
  sql.exec('CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY, data TEXT)')
  const read = () => JSON.parse(sql.prepare('SELECT data FROM snapshot WHERE id=1').get().data)
  const initial = seed()
  initial.users.push({id:'simulator',token:'simulator',role:'customer'})
  sql.prepare('INSERT OR IGNORE INTO snapshot VALUES(1,?)').run(JSON.stringify(initial))
  const streams = new Set()
  const update = sql.prepare('UPDATE snapshot SET data=? WHERE id=1')
  function drain(db,service,dirty=false) {
    const before = JSON.stringify(db)
    service.timers()
    const save = () => update.run(JSON.stringify(db))
    if (dirty || before !== JSON.stringify(db)) save()
    const queued = JSON.stringify(db)
    service.flush(adapters,save)
    if (queued !== JSON.stringify(db)) save()
  }
  const app = http.createServer(async (req,res) => {
    res.setHeader('Content-Type','application/json')
    try {
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) { raw += chunk; check(raw.length <= 65536,413) }
      const url = new URL(req.url,'http://localhost')
      res.setHeader('Cache-Control','no-store')
      if (req.method === 'GET' && url.pathname === '/workbench/' && url.searchParams.has('id')) {
        if (req.headers.authorization) {
          const target = url.searchParams.get('id')
          check(/^[a-f0-9-]{36}$/.test(target),404)
          url.pathname = '/workbench/orders/'+target
        } else {
          // A browser navigation receives only the login shell.
          res.statusCode = 401
        }
      }
      if (req.method === 'GET' && assets.has(url.pathname)) {
        const [mime,data] = assets.get(url.pathname)
        res.setHeader('Content-Type',mime+'; charset=utf-8')
        return res.end(data)
      }
      const db = read()
      const service = notifications(db,now(),templates)
      const u = db.users.find(x => req.headers.authorization === 'Bearer '+x.token)
      check(u,401)
      if (req.method === 'GET' && url.pathname === '/stream') {
        res.writeHead(200,{'Content-Type':'text/event-stream'})
        res.write(': connected\n\n')
        let cursor = Number(url.searchParams.get('after'))
        const push = data => {
          for (const event of feed(data,u,cursor)) {
            res.write('data: '+JSON.stringify(event)+'\n\n')
            cursor = event.seq
          }
        }
        streams.add(push)
        res.on('close',() => streams.delete(push))
        return push(db)
      }
      const result = route(db,u,req.method,url,JSON.parse(raw || '{}'),service)
      if (req.method === 'POST') {
        drain(db,service,true)
        for (const push of streams) push(db)
      }
      res.end(JSON.stringify(result))
    } catch (err) {
      res.statusCode = err.status || (err instanceof SyntaxError ? 400 : 500)
      res.end(JSON.stringify({error:res.statusCode}))
    }
  })
  app.adapters = adapters
  app.tick = () => {
    const db = read()
    drain(db,notifications(db,now(),templates))
  }
  const timer = setInterval(app.tick,1000).unref()
  app.on('close',() => { clearInterval(timer); sql.close() })
  return app
}
if (require.main === module) server(process.argv[2] || ':memory:').listen(4040,'127.0.0.1')
module.exports = server
