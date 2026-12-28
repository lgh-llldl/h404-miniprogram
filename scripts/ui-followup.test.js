const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs')
const app=require('../app.json')
const paths=[...app.pages,...app.subPackages.flatMap(s=>s.pages.map(x=>s.root+'/'+x))]
const routes=app.tabBar.list.map(i=>i.pagePath)
const context={globalData:{cart:[]}}
global.getApp=()=>context
global.getCurrentPages=()=>[]
function mount(file){
  let def
  global.Page=p=>def=p
  const fn=require.resolve('../pages/'+file)
  delete require.cache[fn]
  require(fn)
  def.setData=d=>Object.assign(def.data,d)
  return def
}
function setup(){
  context.globalData={cart:[]}
  const calls=[],toasts=[]
  const save=tab=>o=>{calls.push({...o,tab})}
  global.wx={navigateTo:save(false),switchTab:save(true),getStorageSync(){},showToast:o=>toasts.push(o.title)}
  return {calls,toasts}
}
for(const name of ['privacy','vip-agreement','compliance','help','packaging','profile','error404','member','coupons','cart','messages']){
  const file=name+'/'+name
  const markup=fs.readFileSync(__dirname+'/../pages/'+file+'.wxml','utf8')
  const links=new Set([...markup.matchAll(/(?:catch|bind)tap="(go\w+)"/g)].map(x=>x[1]))
  for(const fn of links)test(file+' '+fn+' rapid tap / failed navigation / retry',()=>{
    const {calls,toasts}=setup()
    const p=mount(file)
    p[fn]();p[fn]()
    assert.equal(calls.length,1)
    const o=calls[0],route=o.url.slice(1).split('?')[0]
    assert(paths.includes(route))
    assert.equal(routes.includes(route),o.tab)
    o.fail?.();o.complete?.()
    assert(toasts.length>0)
    p[fn]()
    assert.equal(calls.length,2)
    assert.equal(calls[1].url,o.url)
  })
}
for(const file of ['messages/messages','inbox/detail','inbox/index']) test(file+' order/thread duplicate and failure',()=>{
  const {calls,toasts}=setup()
  const p=mount(file)
  p.session={valid:()=>true}
  p.data.thread={orderId:'one/&'}
  const tap=()=>file==='messages/messages'?p.openOrder({currentTarget:{dataset:{orderId:'one/&'}}}):
    file==='inbox/detail'?p.order():p.open({currentTarget:{dataset:{id:'one/&'}}})
  tap();tap()
  assert.equal(calls.length,1)
  assert(calls[0].url.endsWith('one%2F%26'))
  calls[0].fail?.();calls[0].complete?.()
  assert(toasts.length)
  tap()
  assert.equal(calls.length,2)
})
test('notification without immutable order id has no dead detail link',()=>{
  const w=fs.readFileSync(__dirname+'/../pages/messages/messages.wxml','utf8')
  assert.match(w,/wx:if="{{item.orderId}}" class="msg-order-link"/)
})
test('cart: checkout then add more cannot launch two screens',()=>{
  const h=require('../utils/hours'),before=h.closedNotice
  h.closedNotice=()=>({open:true})
  const {calls}=setup(),p=mount('cart/cart')
  h.closedNotice=before
  p.data.count=1
  p.data.cart=[{id:'solo'}];p.checkout();p.goMenu()
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,'/pages/address/address?next=checkout')
})
test('checkout coupon choice then clear: one return and one selection',()=>{
  setup()
  const p=mount('coupons/coupons'),storage={},id=require('../data/coupons').COUPONS[0].id
  let back=0
  wx.getStorageSync=k=>storage[k]
  wx.setStorageSync=(k,v)=>storage[k]=v
  wx.removeStorageSync=k=>delete storage[k]
  wx.navigateBack=()=>back++
  p.onLoad({from:'checkout'})
  p.select({currentTarget:{dataset:{cid:id}}})
  p.clearSelect()
  assert.equal(back,1)
  assert.equal(storage.h404_selected_coupon,id)
})
test('staff inbox list failed navigation must explain and permit retry',()=>{
  const {calls,toasts}=setup()
  let p
  global.Page=x=>p=x
  require('../backend/workbench/miniprogram/pages/inbox/page')()
  p.session={valid:()=>true}
  const event={currentTarget:{dataset:{id:'t/7'}}}
  p.open(event);p.open(event)
  assert.equal(calls.length,1)
  calls[0].fail?.();calls[0].complete()
  assert.equal(toasts.length,1)
  p.open(event)
  assert.equal(calls.length,2)
})
test('staff thread back double tap and fail unlock',()=>{
  const {calls,toasts}=setup()
  let p
  global.Page=x=>p=x
  require('../backend/workbench/miniprogram/pages/inbox/page')()
  p.session={valid:()=>true}
  wx.navigateBack=o=>calls.push(o)
  p.order();p.order()
  assert.equal(calls.length,1)
  calls[0].fail();calls[0].complete()
  assert.equal(toasts.length,1)
  p.order()
  assert.equal(calls.length,2)
})
test('support tap cancelled by failed switch never changes next tab',()=>{
  const {calls}=setup(),p=mount('profile/profile')
  p.goHelp();p.goSupport()
  assert(!context.globalData.openSupport)
  calls[0].complete()
  p.goSupport()
  assert(context.globalData.openSupport)
  calls[1].fail()
  assert(!context.globalData.openSupport)
})
test('cart returns to earlier hot menu and store follows its own route',()=>{
  const {calls}=setup(),p=mount('cart/cart')
  global.getCurrentPages=()=>[{route:'pages/menu/menu'},{route:'pages/goods/goods'},{route:'pages/cart/cart'}]
  wx.navigateBack=o=>calls.push(o)
  p.goMenu();p.goMenu()
  assert.equal(calls.length,1)
  assert.equal(calls[0].delta,2)
  calls[0].complete()
  p.data.storeOnly=true
  p.goMenu()
  assert.equal(calls[1].url,'/pages/store/store')
  global.getCurrentPages=()=>[]
})
test('checkout coupon fallback fails then permits retry',()=>{
  const {toasts}=setup(),p=mount('coupons/coupons')
  let backs=0
  wx.removeStorageSync=()=>{}
  wx.navigateBack=o=>{backs++;o.fail()}
  wx.redirectTo=o=>{assert.equal(o.url,'/pages/checkout/checkout');o.fail()}
  p.onLoad({from:'checkout'})
  p.clearSelect();p.clearSelect()
  assert.equal(backs,2)
  assert.equal(toasts.length,2)
})
