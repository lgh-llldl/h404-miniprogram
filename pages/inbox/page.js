module.exports=function register(){
const client=require('./client')
const infoLink=require('../../utils/infoLink')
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
const empty={rows:[],groups:[],messages:[],note:null,draft:'',query:'',cursor:'',older:false,thread:null,loading:false,sending:false}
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
    if(this.disposed)return
    if(!staff&&!this.data.detail){
      if(this.getTabBar?.())this.getTabBar().setData({selected: 1})
      this.closed=false
      const state=typeof getApp==='function' && getApp()?.globalData
      if(state?.openSupport){
        state.openSupport=false
        this.failures=0
        this.startCursor=''
        this.counts=null
        this.setData({group:'support',query:'',rows:[],cursor:'',older:false})
        this.filter()
        wx.pageScrollTo?.({scrollTop:0,duration:0})
        return this.newest()
      }
    }
    this.failures=0
    return this.refresh()
  },
  pause(){
    clearTimeout(this.timer)
    this.timer=null
    this.loadToken=this.noteToken=null
    if(this.data.loading)this.setData({loading:false})
  },
  onHide(){this.hidden=true;this.pause()},
  onUnload(){this.hidden=true;this.disposed=true;this.invalidate()},
  schedule(){
    clearTimeout(this.timer)
    if(this.closed||this.hidden||this.data.sending||this.loadToken)return
    const delay=Math.min(60000,(this.data.detail?10000:20000)*2**(this.failures||0))
    this.timer=setTimeout(()=>this.refresh(false,true),delay)
    this.timer?.unref?.()
  },
  invalidate(){
    this.pause()
    this.closed=true
    this.stop?.()
    this.lastOwn=this.stop=this.attempt=this.read=this.session=this.source=this.id=this.counts=this.reportKey=null
    this.history=false
    this.startCursor=''
    this._followingLink=false
    const group=!staff&&!this.data.detail&&this.data.group==='support'?'support':''
    this.setData({...empty,ended:true,group,matches:0,anchor:'',status:'',retry:false,error:'身份已变化，请重新进入'})
    if(group&&!this.disposed)this.filter()
  },
  valid(){
    if(this.closed)return false
    if(!this.session?.valid()){this.invalidate();return false}
    return true
  },
  onPullDownRefresh(){return this.refresh().finally(()=>wx.stopPullDownRefresh())},
  more(){if(this.data.cursor)return this.refresh(true)},
  retryList(){
    if(this.disposed||this.hidden||this.data.detail)return
    if(!staff&&this.closed)return this.onShow()
    return this.refresh()
  },
  newest(){return this.refresh('newest')},
  async refresh(more=false,quiet=false){
    if(this.closed||this.hidden||this.data.sending||this.loadToken)return
    clearTimeout(this.timer)
    const token=this.loadToken={}
    const current=()=>this.loadToken===token&&!this.hidden&&this.valid()
    if(!quiet)this.setData({loading:true,error:''})
    try{
      if(!this.session){
        const session=await client.session()
        if(this.loadToken!==token||this.closed)return
        this.session=session
        this.stop=session.watch?.(()=>this.invalidate())
      }
      if(!current())return
      const session=this.session
      if(this.source){
        const q=this.source
        const result=await session.request('/order-threads?orderId='+enc(q.orderId)+(q.ref&&q.role!=='support'?'&scope='+enc(q.ref):''))
        if(!current())return
        const prior=result.items.find(t=>t.peerRole===q.role&&t.orderId===q.orderId)
        if(!prior){this.failures=0;this.setData({error:''});return}
        this.id=prior.threadId
        this.source=null
      }
      const cursor=more===true?this.data.cursor:''
      if(!this.id){
        if(!staff&&!cursor){
          this.noteToken=token
          session.request('/messages').then(r=>{
            if(this.noteToken===token&&!this.hidden&&this.session===session&&this.valid())
              this.setData({note:{count:r.unreadCount,text:require('../../utils/messageApi').deliveryText(r.items?.[0])||'暂无通知',when:time(r.items?.[0]?.createdAt)}})
          }).catch(e=>{
            if(this.noteToken!==token||this.session!==session||this.hidden||!this.valid())return
            if(e.statusCode===401)this.failure(e)
            else this.setData({note:{text:'通知同步失败，点击查看'}})
          })
        }
        // Re-fetch the visible window, including permission changes. Never retain an
        // older page solely because it fell outside the server's first 100 rows.
        const reset=more==='newest'
        const shift=cursor&&this.data.rows.length>=100
        const start=reset?'':shift?cursor:this.startCursor||''
        const after=cursor||start
        const limit=cursor||reset?20:Math.max(20,this.data.rows.length)
        const path='/order-threads?'+(after?'cursor='+enc(after)+'&':'')+'limit='+limit+'&stable=1'
        const r=await session.request(path)
        if(!current())return
        const map=new Map((cursor&&!shift?this.data.rows:[]).map(t=>[t.threadId,t]))
        for(const t of r.items)map.set(t.threadId,card(t))
        this.counts=r.counts
        this.startCursor=start
        this.setData({rows:[...map.values()],older:!!start,cursor:r.nextCursor,error:''})
        this.filter()
      }else{
        const base='/order-threads/'+enc(this.id)
        const r=await session.request(base+'/messages'+(cursor?'?before='+enc(cursor):'?limit=60'))
        if(!current())return
        if(r.thread.threadId!==this.id||r.items.some(m=>m.threadId!==this.id))throw {statusCode:404}
        const previous=this.data.messages
        // While browsing, recheck authorization and reply permissions, but never replace
        // the earlier page with the newest window or acknowledge unseen messages.
        if(this.history&&!cursor&&previous.length){
          const status=r.thread.unreadCount?'有新消息 · 查看最新':'返回最新消息'
          this.setData({thread:card(r.thread),status,error:''})
          this.failures=0
          return
        }
        const bySeq=new Map((cursor?previous:[]).map(m=>[m.seq,m]))
        for(const m of r.items)bySeq.set(m.seq,{...m,when:time(m.createdAt)})
        const all=[...bySeq.values()].sort((a,b)=>a.seq-b.seq)
        if(!cursor)this.lastOwn=all.slice().reverse().find(m=>m.mine)?.text
        const latest=all[all.length-1]?.seq
        const changed=latest!==previous[previous.length-1]?.seq
        if(cursor)this.history=true
        const messages=this.history||r.thread.unreadCount>20?all:all.slice(-20)
        const next=messages.length<all.length?String(messages[0].seq):r.nextCursor
        const jump=!cursor&&!this.history&&(changed||!quiet)
        if(jump)this.setData({anchor:''})
        let status=this.data.retry?'发送未确认，请重试':this.data.status==='会话有更新，请核对后再发送'?this.data.status:''
        if(this.history)status=r.thread.unreadCount?'有新消息 · 查看最新':'返回最新消息'
        this.setData({thread:card(r.thread),messages,cursor:next,anchor:jump?'end':'',error:'',status})
        if(!this.history&&latest&&r.thread.unreadCount&&!cursor&&current()){
          if(this.read?.seq!==latest)this.read={seq:latest,key:key()}
          let ack
          try{ack=await session.request(base+'/read',{throughSeq:latest},this.read.key)}
          catch(e){
            if([401,403,404].includes(e.statusCode))throw e
            if(current()){
              this.failures=Math.min(4,(this.failures||0)+1)
              this.setData({status:'已读未同步，请刷新'})
            }
            return
          }
          if(!current())return
          if(ack.threadId!==this.id||ack.throughSeq<latest)throw Error()
          this.setData({thread:{...this.data.thread,unreadCount:ack.unreadCount}})
        }
      }
      this.failures=0
    }catch(e){
      if(this.loadToken===token){
        this.failures=Math.min(4,(this.failures||0)+1)
        this.failure(e)
      }
    }finally{
      if(this.loadToken===token){
        this.loadToken=null
        this.setData({loading:false})
        this.schedule()
      }
    }
  },
  browsing(){if(this.data.messages.length>4)this.history=true},
  leaveThread(){
    if(this.hidden||this.disposed||this.leaving)return
    this.leaving=true
    const fail=()=>{this.leaving=false;wx.showToast({title:'返回失败，请重试',icon:'none'})}
    return wx.switchTab({url:'/pages/inbox/index',fail})
  },
  latest(){
    if(this.closed)return this.leaveThread()
    this.history=false;this.setData({status:''});return this.refresh()},
  report(e){
    const seq=Number(e.currentTarget.dataset.seq)
    const session=this.session
    if(this.hidden||!this.valid()||!this.data.messages.some(m=>m.seq===seq&&!m.mine))return
    return wx.showModal({title:'举报这条消息？',content:'提交后将记录这条订单消息，等待人工核查。',confirmText:'举报',
      success:async res=>{
        if(!res.confirm||this.hidden||this.reporting||session!==this.session||!this.valid())return
        this.reporting=true
        try{
          if(this.reportKey?.seq!==seq)this.reportKey={seq,key:key()}
          const r=await session.request('/order-threads/'+enc(this.id)+'/reports',{seq},this.reportKey.key)
          if(session!==this.session||!this.valid())return
          if(!r.received||r.seq!==seq||r.threadId!==this.id)throw Error()
          wx.showToast({title:'举报已记录',icon:'none'})
        }catch(e){if(session===this.session)this.failure(e)}
        finally{this.reporting=false}
      }})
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
      return {id,name,items,last:items[0],count:(q?null:this.counts?.[id])??items.reduce((s,t)=>s+t.unreadCount,0)}
    })
    this.setData({groups,matches:rows.length})
  },
  search(e){this.setData({query:e.detail.value});this.filter()},
  toggle(e){const group=e.currentTarget.dataset.id;this.setData({group:this.data.group===group?'':group})},
  open(e){
    if(this.hidden||!this.valid())return
    const id=e.currentTarget.dataset.id
    if(!id)return
    infoLink(this,'/pages/inbox/detail?threadId='+enc(id),{keepPage:true})
  },
  order(){
    if(this.hidden||!this.valid())return
    infoLink(this,'/pages/order-detail/order-detail?id='+enc(this.data.thread.orderId),{keepPage:true})
  },
  edit(e){if(!this.closed&&!this.data.sending)this.setData({draft:e.detail.value,retry:false,status:''})},
  async send(){
    const text=this.data.draft.trim()
    if(!text&&this.data.draft&&!this.hidden&&!this.closed)return wx.showToast({title:'消息不能只含空格',icon:'none'})
    if(this.hidden||!text||this.data.sending||this.data.loading||!this.data.thread?.canReply||!this.valid())return
    this.pause()
    this.setData({sending:true,error:'',status:'',retry:false})
    let reload=false
    try{
      if(this.attempt?.text!==text){
        const messages=this.data.messages
        const previous=this.lastOwn||messages.slice().reverse().find(m=>m.mine)?.text
        // No draft, hash of short user text, recipient or credential is stored on disk.
        // After a restart, reconcile against the authorized server history first.
        if(previous&&previous===(text.normalize?text.normalize('NFKC'):text)){
          const confirmed=await new Promise(resolve=>{
            if(!wx.showModal)return resolve(false)
            wx.showModal({title:'相同消息已发送',content:'你上一条消息内容相同，仍要再发一次吗？',
              confirmText:'再次发送',success:r=>resolve(r.confirm===true),fail:()=>resolve(false)})
          })
          if(!confirmed||this.hidden||!this.valid())return
        }
        this.attempt={text,key:key(),grantKey:key(),source:this.source,expectedSeq:messages[messages.length-1]?.seq||0}
      }
      const a=this.attempt, q=this.attempt.source
      const body={text,expectedSeq:a.expectedSeq}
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
      this.history=false
      this.id=r.threadId
      this.source=null
      this.attempt=null
      this.setData({draft:'',thread:card(r.thread),status:'已发送，正在同步'})
      reload=true
    }catch(e){
      if(!this.valid())return
      if(e.code==='THREAD_CHANGED'){
        this.attempt=null
        this.setData({retry:false,status:'会话有更新，请核对后再发送'})
        reload=true
      }else{
        if(e.statusCode===409&&e.code==='THREAD_READ_ONLY')this.setData({'thread.canReply':false,'thread.state':'只读'})
        this.setData({retry:true,status:'发送未确认，请重试'})
        this.failure(e)
      }
    }finally{if(!this.closed){this.setData({sending:false});this.schedule()}}
    if(reload)await this.refresh()
  }
})
}
