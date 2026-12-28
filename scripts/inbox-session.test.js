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
