module.exports=function register(){
const client=require('./client')
const staff=client.staff
const enc=encodeURIComponent
const key=()=> 'chat-'+Date.now()+'-'+Math.random().toString(36).slice(2)
const time=value=>{
  const d=new Date(value)
  return isNaN(+d)?'':(d.getMonth()+1)+'/'+d.getDate()+' '+[d.getHours(),d.getMinutes()].map(n=>('0'+n).slice(-2)).join(':')
}
const roles={support:'官方客服',merchant:'商家',runner:'配送员'}
function card(t){
  const business={hot_food:'热食直达',convenience:'小卖部'}[t.channel]||''
  return {...t,shown:t.displayOrderNo||t.orderNo,business,when:time(t.updatedAt),name:staff?'顾客':t.peerRole==='runner'?'配送员':t.peerLabel||roles[t.peerRole],
    state:t.canReply?'可回复':t.readOnlyReason==='REPLY_LIMIT'?'回复次数已用完':'只读'}
}
function hint(e){
  return ({202:'等待审核，请刷新查看',400:'请修改内容，不要发送联系方式或链接',401:'登录已过期，请重新登录',403:'无权联系该订单',404:'会话不可用',409:'状态已变化，请刷新核对',429:'发送过于频繁，请稍后再试',503:'审核暂不可用，请稍后重试'})[e.statusCode]||'连接异常，请重试'
}
const empty={rows:[],groups:[],messages:[],note:null,draft:'',query:'',cursor:'',thread:null,loading:false,sending:false}
Page({
  data:{...empty,staff,group:'',detail:false,error:'',status:''},
  onLoad(q={}){
    this.id=q.threadId
    this.source=staff && !this.id && q.orderId && roles[q.role]?q:null
    const detail=!!(this.id||this.source)
    this.setData({detail,thread:this.source?{businessDate:q.businessDate||'',shown:q.orderNo||q.orderId,name:'顾客',business:roles[q.role],state:'仅限本单',canReply:true}:null})
    if(detail) wx.setNavigationBarTitle({title:'订单消息'})
  },
  onShow(){
    this.hidden=false
    if(!staff && !this.data.detail){
      if(this.getTabBar?.()) this.getTabBar().setData({selected: 1})
      if(this.closed)this.closed=false
    }
    return this.refresh()
  },
  onHide(){this.hidden=true},
  onUnload(){this.closed=true;this.stop?.();this.attempt=null},
  invalidate(){
    this.loadToken=null
    this.stop?.()
    this.attempt=null
    this.read=null
    this.session=null
    if(!this.closed)this.setData({...empty,error:'身份已变化，请重新进入'})
    this.closed=true
  },
  valid(){
    if(this.closed)return false
    if(!this.session?.valid()){this.invalidate();return false}
    return true
  },
  onPullDownRefresh(){return this.refresh().finally(()=>wx.stopPullDownRefresh())},
  more(){if(this.data.cursor)return this.refresh(true)},
  async refresh(more=false){
    if(this.closed||this.data.loading||this.data.sending)return
    const token=this.loadToken={}
    this.setData({loading:true,error:''})
    try{
      if(!this.session){
        this.session=await client.session()
        if(this.closed)return
        this.stop=this.session.watch?.(()=>this.invalidate())
      }
      if(!this.valid()||this.source)return
      if(this.id && more!==true)this.setData({anchor:''})
      const cursor=more===true?this.data.cursor:''
      const base=this.id?'/order-threads/'+enc(this.id):'/order-threads'
      if(!staff&&!this.id&&!cursor){
        const session=this.session
        session.request('/messages').then(r=>{
          if(this.loadToken===token&&this.valid())this.setData({note:{count:r.unreadCount,text:r.items?.[0]?.content||'暂无通知',when:time(r.items?.[0]?.createdAt)}})
        }).catch(()=>{if(this.loadToken===token&&this.valid())this.setData({note:{text:'点此查看通知'}})})
      }
      const activeSession=this.session
      const r=await activeSession.request(base+(this.id?'/messages':'')+(cursor?'?'+(this.id?'before':'cursor')+'='+enc(cursor):''))
      if(this.session!==activeSession||!this.valid())return
      if(this.id){
        if(r.thread.threadId!==this.id||r.items.some(m=>m.threadId!==this.id))throw {statusCode:404}
        const messages=r.items.map(m=>({...m,when:time(m.createdAt)})).concat(cursor?this.data.messages:[])
        this.setData({thread:card(r.thread),messages,cursor:r.nextCursor,anchor:cursor?'':'end',status:''})
        const seq=messages[messages.length-1]?.seq
        if(!this.hidden&&seq&&r.thread.unreadCount&&!cursor){
          if(this.read?.seq!==seq)this.read={seq,key:key()}
          try{await this.session.request(base+'/read',{throughSeq:seq},this.read.key)}
          catch(e){if([401,403,404].includes(e.statusCode))throw e
            if(this.valid())this.setData({status:'已读未同步，请刷新'})}
        }
      }else{
        const rows=(cursor?this.data.rows:[]).concat(r.items.map(card))
        this.setData({rows,cursor:r.nextCursor})
        this.filter()
      }
    }catch(e){if(this.loadToken===token)this.failure(e)}
    finally{if(!this.closed&&this.loadToken===token)this.setData({loading:false})}
  },
  failure(e){
    if(this.closed||this.session&&!this.valid())return
    if([401,403,404].includes(e.statusCode)){
      this.invalidate()
      this.setData({error:hint(e)})
    }else this.setData({error:hint(e)})
  },
  filter(){
    const q=this.data.query.trim().toLowerCase()
    const rows=this.data.rows.filter(t=>[t.name,t.shown,t.businessDate,t.orderNo,t.lastText,t.business,roles[t.peerRole]].join(' ').toLowerCase().includes(q))
    const groups=['support','hot_food','convenience','runner'].map(id=>{
      const items=rows.filter(t=>(t.peerRole==='merchant'?t.channel:t.peerRole)===id)
      const name={support:'H404 官方客服',hot_food:'热食直达 · 商家',convenience:'小卖部 · 商家',runner:'配送员'}[id]
      return {id,name,items,last:items[0],count:items.reduce((s,t)=>s+t.unreadCount,0)}
    })
    this.setData({groups,matches:rows.length})
  },
  search(e){this.setData({query:e.detail.value});this.filter()},
  toggle(e){const group=e.currentTarget.dataset.id;this.setData({group:this.data.group===group?'':group})},
  open(e){
    if(!this.valid()||this.opening)return
    const id=e.currentTarget.dataset.id
    if(!id)return
    this.opening=true
    wx.navigateTo({url:'/pages/inbox/detail?threadId='+enc(id),complete:()=>{this.opening=false}})
  },
  order(){
    if(!this.valid())return
    if(staff)wx.navigateBack()
    else wx.navigateTo({url:'/pages/order-detail/order-detail?id='+enc(this.data.thread.orderId)})
  },
  edit(e){if(!this.data.sending)this.setData({draft:e.detail.value})},
  async send(){
    const text=this.data.draft.trim()
    if(!text||this.data.sending||this.data.loading||!this.data.thread?.canReply||!this.valid())return
    this.setData({sending:true,error:'',status:''})
    let reload=false
    try{
      if(this.attempt?.text!==text)this.attempt={text,key:key(),grantKey:key()}
      const a=this.attempt, q=this.source
      const body={text}
      let path
      if(q){
        const root='/orders/'+enc(q.orderId)
        path=root+'/order-threads'
        if(q.role==='support'){
          if(!a.grant)a.grant=(await this.session.request(root+'/support-grant',{},a.grantKey)).supportGrantId
          if(!this.valid())return
          body.supportGrantId=a.grant
        }else if(q.role==='merchant')body.merchantOrderId=q.ref
        else body.taskId=q.ref
      }else path='/order-threads/'+enc(this.id)+'/messages'
      const r=await this.session.request(path,body,a.key)
      if(!this.valid())return
      if(!r.threadId||r.thread?.threadId!==r.threadId||r.message?.threadId!==r.threadId|| (q?r.thread.orderId!==q.orderId:r.threadId!==this.id))throw Error()
      this.id=r.threadId
      this.source=null
      this.attempt=null
      this.setData({draft:'',thread:card(r.thread),status:'已发送，正在同步'})
      reload=true
    }catch(e){
      if(!this.valid())return
      if(e.statusCode===409&&e.code==='THREAD_READ_ONLY')this.setData({'thread.canReply':false,'thread.state':'只读'})
      this.failure(e)
    }finally{if(!this.closed)this.setData({sending:false})}
    if(reload)await this.refresh()
  }
})
}
