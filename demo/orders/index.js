const api = require("../utils/api")
const labels = {
  unpaid:'待支付', pending:'待接单', accepted:'已接单', ready:'待取餐',
  delivering:'配送中', delivered:'已送达', refund_pending:'已取消，待退款',
  refunded:'已退款', cancelled:'已取消', rejected:'已拒单'
}

Page({
  data: { orders: [], labels, reasons: ['错餐','漏餐','超时'], account: 'customer' },
  onLoad(query) {
    this.account = query.sim === '1' ? 'simulator' : 'customer'
    this.setData({ account: this.account })
  },
  onShow() {
    this.catalog()
    this.refresh()
    this.timer = setInterval(() => this.refresh(), 3000)
  },
  onHide() { clearInterval(this.timer) },
  onUnload() { clearInterval(this.timer) },
  catalog() {
    return api.request({path:'/catalog',token:this.account}).then(({stores,products}) => {
      const menu = products.filter(p=>stores.some(s=>s.open && s.id===p.store))
        .map(p=>({...p,shop:stores.find(s=>s.id===p.store).name}))
      this.setData({menu,selected:[]})
    }).catch(err=>this.setData({error:api.errorMessage(err)}))
  },
  choose(e) { this.setData({selected:e.detail.value}) },
  async buy() {
    if (this.data.busy) return
    const items = this.data.menu.filter(p=>this.data.selected.includes(p.id))
      .map(({id,price})=>({id,price,qty:1}))
    if (!items.length) return
    const token = this.account
    this.setData({busy:true})
    try {
      const order = await api.request({token,path:'/orders',data:{
        items,amount:items.reduce((sum,p)=>sum+p.price,0),
        address:{area:'东区',dorm:'演示寝室',bed:'示例床位',phone:'13800000000'}
      }})
      await api.request({token,path:'/orders/'+order.id+'/notify',data:order.payment})
      this.refresh()
    } catch (err) {
      wx.showToast({title:api.errorMessage(err),icon:'none'})
    } finally { this.setData({busy:false}) }
  },
  request(path, data, done) {
    const fail = () => this.setData({error:'请求失败，请检查本地服务和订单状态'})
    wx.request({
      url:api.getBaseUrl()+'/orders'+path,
      method:data ? 'POST' : 'GET',
      header:{Authorization:'Bearer '+this.account},
      data,
      success:res => res.statusCode === 200 ? done(res.data) : fail(),
      fail
    })
  },
  refresh() {
    this.request('', null, orders => this.setData({orders:orders.reverse(),error:''}))
  },
  report(e) {
    const id = e.currentTarget.dataset.id
    wx.showActionSheet({
      itemList:this.data.reasons,
      success:({tapIndex}) => this.request('/'+id+'/report',
        {kind:['wrong','missing','overtime'][tapIndex]}, () => this.refresh())
    })
  },
  goHub() {
    wx.navigateTo({ url: '/demo/hub/index' })
  }
})
