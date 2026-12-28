const test=require('node:test'),assert=require('node:assert/strict')
const client=require('../pages/inbox/client')
const thread={threadId:'T',orderId:'immutable',peerRole:'runner',channel:'convenience',displayOrderNo:'036',businessDate:'2026-12-28',canReply:true,unreadCount:0}
function session(request){
  let reset
  return {valid:()=>true,watch(fn){reset=fn;return ()=>{}},logout(){reset()},request}
}
function mount(t,s,q={}){
  const original=client.session
  client.session=async()=>s
  let p
  global.wx={setNavigationBarTitle(){}}
  global.Page=x=>{p=x}
  require('../pages/inbox/page')()
  p.setData=d=>Object.assign(p.data,d)
  p.onLoad(q)
  t.after(()=>{p.onUnload();client.session=original;delete global.Page;delete global.wx})
  return p
}
test('previous account delayed 401 cannot invalidate replacement inbox',async t=>{
  let reject
  const first=session(async path=>path==='/messages'?{}:new Promise((_,fail)=>{reject=fail}))
  const p=mount(t,first)
  const old=p.onShow()
  await new Promise(resolve=>setImmediate(resolve))
  first.logout()
  client.session=async()=>session(async()=>({items:[thread]}))
  await p.onShow()
  assert.equal(p.data.rows.length,1)
  reject({statusCode:401})
  await old
  assert.equal(p.data.rows.length,1)
  assert.equal(p.data.error,'')
})
test('one courier group across pages, business and date preserved, search and immutable route',async t=>{
  const p=mount(t,session(async path=>path.includes('?cursor=')?{items:[{...thread,threadId:'B',channel:'hot_food',displayOrderNo:'1500'}]}:{items:[thread],nextCursor:'x'}))
  await p.onShow();await p.more()
  const groups=p.data.groups.filter(g=>g.id==='runner')
  assert.equal(groups.length,1)
  assert.deepEqual(groups[0].items.map(i=>[i.business,i.shown]),[['小卖部','036'],['热食直达','1500']])
  p.search({detail:{value:'036'}})
  assert.equal(p.data.matches,1)
  wx.navigateTo=({url})=>assert.equal(url,'/pages/inbox/detail?threadId=T')
  p.open({currentTarget:{dataset:{id:'T'}}})
})
test('lost send retries with same key, edits receive fresh key, no invented bubbles',async t=>{
  const keys=[]
  const p=mount(t,session(async(path,data,key)=>{
    if(!data)return {thread,items:[]}
    keys.push(key);throw Error('offline')
  }),{threadId:'T'})
  await p.onShow()
  p.edit({detail:{value:'好的'}})
  await Promise.all([p.send(),p.send()]);await p.send()
  p.edit({detail:{value:'收到'}});await p.send()
  assert.equal(keys.length,3)
  assert.equal(keys[0],keys[1]);assert.notEqual(keys[1],keys[2])
  assert.equal(p.data.messages.length,0)
  assert.equal(p.data.draft,'收到')
})
test('server number is presentation only and never replaces the order identity',()=>{
  const {toPageOrder}=require('../utils/orderApi')
  for(const number of ['000','036','499','500','523','999','1000','1500',null]){
    const row=toPageOrder({orderId:'immutable',orderNo:'legacy-full-number',displayOrderNo:number,businessDate:'2026-06-01'})
    assert.equal(row.id,'immutable')
    assert.equal(row.orderNo,'legacy-full-number')
    assert.equal(row.displayOrderNo,number)
    assert.equal(row.businessDate,'2026-06-01')
  }
})

test('foreground polls back off, retry failed read with same key, stop on hide and unload',async t=>{
  let calls=0,delay,fire
  const keys=[]
  t.mock.method(global,'setTimeout',(cb,ms)=>{fire=cb;delay=ms;return {}})
  t.mock.method(global,'clearTimeout',()=>{fire=null})
  const p=mount(t,session(async(path,data,key)=>{
    if(data){
      keys.push(key)
      if(keys.length===1)throw Error('offline')
      return {threadId:'T',throughSeq:1,unreadCount:0}
    }
    if(++calls<=3)throw Error('offline')
    return {thread:{...thread,unreadCount:1},items:[{threadId:'T',messageId:'M',seq:1}]}
  }),{threadId:'T'})
  await p.onShow()
  assert.equal(delay,20000)
  await fire();assert.equal(delay,40000)
  await fire();assert.equal(delay,60000)
  await fire();assert.equal(p.data.thread.unreadCount,1)
  assert.match(p.data.status,/已读未同步/)
  await fire()
  assert.equal(delay,10000)
  assert.equal(p.data.thread.unreadCount,0)
  assert.equal(keys.length,2);assert.equal(keys[0],keys[1])
  p.onHide();assert.equal(fire,null)
  await p.onShow();assert.ok(fire)
  p.onUnload();assert.equal(fire,null);assert.deepEqual(p.data.messages,[])
})

test('hidden late detail response cannot render or acknowledge messages',async t=>{
  let done,reads=0
  const p=mount(t,session(async(path,data)=>{
    if(data){reads++;return {}}
    return new Promise(resolve=>{done=resolve})
  }),{threadId:'T'})
  const open=p.onShow()
  await new Promise(resolve=>setImmediate(resolve))
  p.onHide()
  done({thread:{...thread,unreadCount:1},items:[{threadId:'T',seq:1}]})
  await open
  assert.equal(reads,0);assert.deepEqual(p.data.messages,[])
})

test('history pages sorted, overlap removed, incoming report requires explicit confirmation',async t=>{
  let reports=0,confirm=false
  const p=mount(t,session(async(path,data)=>{
    if(data){
      assert.equal(path,'/order-threads/T/reports')
      assert.deepEqual(data,{seq:1});reports++
      return {threadId:'T',seq:1,received:true}
    }
    const seq=path.includes('before=')?[2,1]:[3,2]
    return {thread,items:seq.map(n=>({threadId:'T',messageId:'m'+n,seq:n,mine:n===2})),nextCursor:seq[0]===3?'2':null}
  }),{threadId:'T'})
  await p.onShow();await p.more()
  assert.deepEqual(p.data.messages.map(x=>x.seq),[1,2,3])
  wx.showModal=o=>o.success({confirm})
  wx.showToast=()=>{}
  const report=seq=>p.report({currentTarget:{dataset:{seq}}})
  report(1);confirm=true;report(2)
  assert.equal(reports,0)
  report(1);assert.equal(reports,1)
})

test('stable cursor survives a moving page boundary and counts unseen pages',async()=>{
  const {handle}=require('../backend/mock/lib/threads')
  const rows=Array.from({length:23},(_,i)=>({id:'t'+i,customer_id:'buyer',order_id:'o'+i,kind:'merchant',
    scope_id:'m',messages:[{side:'merchant',seq:1,createdAt:new Date(1700000000000-i*1000).toISOString()}],customer_read:0}))
  const store={list:()=>rows,order:()=>({customerId:'buyer',channel:'hot_food',paymentStatus:'paid',
    fulfillmentStatus:'preparing',stores:[{merchantOrderId:'m',kitchenStatus:'accepted'}]})}
  const get=cursor=>handle(store,{role:'customer',userId:'buyer'},{action:'list',query:new URLSearchParams(cursor?{stable:'1',cursor}:{stable:'1'})})
  const first=await get()
  assert.equal(first.counts.hot_food,23)
  assert.equal(first.items.length,20)
  rows[19].messages[0].createdAt=new Date(1800000000000).toISOString()
  const rest=await get(first.nextCursor)
  assert.deepEqual(rest.items.map(x=>x.threadId),['t20','t21','t22'])
})

test('history beyond 100 stays reachable through background refresh and returns to latest',async t=>{
  const all=Array.from({length:243},(_,i)=>({...thread,threadId:'T'+i,unreadCount:i===242?1:0}))
  const p=mount(t,session(async path=>{
    if(path==='/messages')return {}
    const params=new URL(path,'http://127.0.0.1').searchParams
    const from=Number(params.get('cursor'))||0
    const end=from+Math.min(100,Number(params.get('limit'))||20)
    return {items:all.slice(from,end),nextCursor:end<all.length?String(end):null,counts:{runner:1}}
  }))
  await p.onShow()
  for(let n=0;n<5;n++)await p.more()
  const oldest=p.data.rows[p.data.rows.length-1].threadId
  assert.equal(oldest,'T119')
  p.onHide();await p.onShow()
  assert.equal(p.data.rows[p.data.rows.length-1].threadId,oldest)
  for(let i=0;i<12&&p.data.cursor;i++){
    await p.more()
    await p.refresh(false,true)
  }
  assert.equal(p.data.rows[p.data.rows.length-1].threadId,'T242')
  assert.equal(p.data.groups.find(g=>g.id==='runner').count,1)
  await p.newest()
  assert.equal(p.data.rows[0].threadId,'T0')
})

test('lost response, process replacement and retyping cannot silently resend',async t=>{
  let writes=0,confirmed=false
  const stored=[]
  const s=session(async(path,body)=>{
    if(!body)return {thread,items:stored.slice()}
    writes++
    assert.equal(body.expectedSeq,stored.length)
    stored.push({messageId:'M'+writes,seq:writes,threadId:'T',mine:true,text:body.text})
    if(writes===1)throw Error('connection lost after commit')
    return {thread,threadId:'T',message:stored[1]}
  })
  const first=mount(t,s,{threadId:'T'})
  await first.onShow()
  first.edit({detail:{value:'收到'}})
  await first.send()
  assert.ok(first.data.retry);first.onUnload()
  const next=mount(t,s,{threadId:'T'})
  wx.showModal=o=>o.success({confirm:confirmed})
  await next.onShow()
  assert.equal(next.data.draft,'')
  assert.equal(next.data.messages.length,1)
  next.edit({detail:{value:'收到'}})
  await next.send()
  assert.equal(writes,1)
  confirmed=true
  await next.send()
  assert.equal(writes,2)
})
