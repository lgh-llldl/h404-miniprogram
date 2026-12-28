const test=require('node:test'), assert=require('node:assert/strict')
function page(file){
  let p
  global.Page=x=>p=x
  delete require.cache[require.resolve(file)]
  require(file)
  p.setData=d=>Object.assign(p.data,d)
  return p
}
for(const staff of [false,true])for(const detail of [true,false]){
  const root=(staff?'../backend/workbench/miniprogram':'..')+'/pages/inbox/'
  test(root+(detail?'detail':'index')+' expired session leaves stale context',async t=>{
    const client=require(root+'client'),old=client.session
    let calls=0,urls=[]
    global.wx={setNavigationBarTitle(){},switchTab:o=>urls.push(o.url),reLaunch:o=>urls.push(o.url)}
    client.session=async()=>{calls++;throw {statusCode:401}}
    const p=page(root+(detail?'detail':'index'))
    t.after(()=>{p.onUnload();client.session=old})
    p.onLoad(detail?{threadId:'prev'}:{})
    p.setData({draft:'private'})
    await p.onShow()
    assert.equal(p.data.draft,'')
    assert(!p.id)
    if(detail)await p.latest()
    else if(staff)await (p.retryList||p.refresh).call(p)
    else await p.retryList()
    if(detail||staff)assert.deepEqual(urls,[staff?'/pages/entry/index':'/pages/inbox/index'])
    else assert.equal(calls,2)
  })
}
test('prizes show actual local record and keep wallet shortcut',()=>{
  let modal,route,lot
  global.wx={getStorageSync:k=>k==='h404_lot'?lot:null,showModal:o=>modal=o,navigateTo:o=>route=o.url}
  const p=page('../pages/play/play')
  p.showPrize()
  assert.match(modal.content,/暂无/)
  lot={day:'2026-03-01',result:'未中签'}
  p.showPrize()
  assert.match(modal.content,/2026-03-01.*未中签/s)
  modal.success({confirm:true})
  assert.equal(route,'/pages/coupons/coupons')
})
test('unavailable recruitment cannot claim success or store contact data',()=>{
  let modal
  global.wx={showModal:o=>modal=o,getStorageSync(){},setStorageSync(){assert.fail('stored private data')}}
  const p=page('../pages/captain/captain')
  p.setData({bed:"312 · 上铺A",phone:"13800138000"})
  p.submit()
  assert.match(modal.content,/未开放/)
})
test('50 synthetic orders: one list across the render bridge, filters and double tap',()=>{
  const p=page('../pages/orders/orders')
  const goods=Array.from({length:50},(_,i)=>({id:'o'+i,status:i%2?'delivered':'paid',createdAt:i,items:[{name:'热食',num:1}]}))
  const calls=[]
  p.setData=d=>{calls.push(d);Object.assign(p.data,d)}
  p.showOrders(goods,[],{loading:false})
  console.log('initial setData JSON bytes',Buffer.byteLength(JSON.stringify(calls[0])))
  assert.equal(p.data.list.length,50)
  const tap=f=>({currentTarget:{dataset:{f}}})
  p.setFilter(tap('active'));p.setFilter(tap('active'))
  assert.equal(calls.length,2)
  assert.equal(p.data.list.length,25)
  p.setFilter(tap('done'))
  assert.equal(p.data.list[0].id,'o49')
  let opens=0
  global.wx={navigateTo:o=>{assert.equal(o.url,'/pages/order-detail/order-detail?id=o49');opens++}}
  const e={currentTarget:{dataset:{id:'o49'}}}
  p.open(e);p.open(e)
  assert.equal(opens,1)
  assert(!calls[0].orders)
})
