const test=require('node:test'),assert=require('node:assert/strict')
const auth=require('../utils/auth')
const wb='../backend/workbench/miniprogram/'
const manager=require(wb+'session/manager')
function mount(t,file,query={}){
  const memory=new Map()
  global.wx={getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}}),
    getStorageSync:k=>memory.get(k),setStorageSync:(k,v)=>memory.set(k,v),removeStorageSync:k=>memory.delete(k),
    getStorageInfoSync:()=>({keys:[...memory.keys()]}),getMenuButtonBoundingClientRect:()=>({top:20,height:32}),
    setNavigationBarTitle(){}}
  let p
  global.Page=x=>p=x
  delete require.cache[require.resolve(file)]
  require(file)
  p.setData=d=>Object.assign(p.data,d)
  p.onLoad(query)
  t.after(()=>{p.onUnload();delete global.wx;delete global.Page})
  return p
}
const login=id=>auth.saveSession({token:'t'+id,userId:id})
test('order switch clears rows and unread; stale response cannot repaint',async t=>{
  const p=mount(t,'../pages/orders/orders')
  login('A')
  p.loadGoods=async()=>[{id:'old',bedText:'old bed'}]
  p.loadPasses=async()=>[]
  p.loadUnreadMessages=()=>p.setData({unreadMessages:4})
  await p.onShow()
  assert.equal(p.data.list.length,1)
  let finish
  p.loadGoods=()=>new Promise(r=>finish=r)
  const pending=p.onShow()
  login('B')
  console.log('rows at switch',p.data.list.length)
  finish([{id:'stale'}]);await pending
  assert.deepEqual(p.data.list,[])
  assert.equal(p.data.unreadMessages,0)
  assert.equal(p.data.counts.all,0)
  p.loadGoods=async()=>[{id:'current'}]
  await p.onShow()
  assert.equal(p.data.list[0].id,'current')
})
test('old membership cancel confirmation after account change cannot submit',async t=>{
  const p=mount(t,'../pages/orders/orders'),vip=require('../utils/vip'),old=vip.request
  login('A')
  let confirm,writes=0
  wx.showModal=o=>confirm=o.success
  vip.request=async()=>{writes++}
  t.after(()=>vip.request=old)
  p.showOrders([],[{type:'membership',paymentStatus:'unpaid',id:'p'}],{loading:false})
  p.onShow=async()=>{}
  p.cancelPass({currentTarget:{dataset:{id:'p'}}})
  auth.clearSession();login('B')
  await confirm({confirm:true})
  assert.equal(writes,0)
})
for(const role of ['merchant/home','runner/pool','admin/overview'])test(role+' clears sensitive rows on session change',t=>{
  const p=mount(t,wb+'pages/'+role+'/index')
  const key=role==='runner/pool'?'trips':'orders'
  p.setData({[key]:[{id:'previous'}],actorId:'old'})
  manager.clearLocalSession()
  assert.equal(p.data[key].length,0)
  assert(!p.data.actorId)
})
for(const base of ['../',wb])test(base+' history survives polling and background without acknowledging unseen messages',async t=>{
  const client=require(base+'pages/inbox/client'),old=client.session
  let latest=80,acks=0,deny=false
  client.session=async()=>({valid:()=>true,request:async path=>{
    if(deny)throw {statusCode:403}
    if(path.endsWith('/read')){acks++;return {threadId:'T',throughSeq:latest,unreadCount:0}}
    const before=Number(new URL('http://localhost'+path).searchParams.get('before'))
    const start=before?before-20:latest-59
    return {thread:{threadId:'T',unreadCount:latest-80},items:Array.from({length:before?20:60},(_,i)=>({seq:start+i,threadId:'T',text:'x'})),nextCursor:start>1?String(start):''}
  }})
  t.after(()=>client.session=old)
  const p=mount(t,base+'pages/inbox/detail',{threadId:'T'})
  await p.onShow()
  for(let i=0;i<3;i++)await p.more()
  assert.equal(p.data.messages[0].seq,1)
  latest++
  await p.refresh(false,true)
  console.log(base,'first visible sequence after poll',p.data.messages[0].seq)
  assert.equal(p.data.messages[0].seq,1)
  p.onHide();await p.onShow()
  assert.equal(p.data.messages[0].seq,1)
  assert.equal(acks,0)
  await p.latest()
  assert.equal(acks,1)
  assert.equal(p.data.messages.at(-1).seq,81)
  deny=true;await p.refresh(false,true)
  assert.equal(p.data.messages.length,0)
})
