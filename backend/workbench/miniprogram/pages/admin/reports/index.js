const panel = require('../panel-state')
const manager = require('../../../session/manager')
const { request } = require('../../../api/request')
const { createIdempotencyKey } = require('../../../utils/id')
const labels = { pending:'待处理', reviewing:'处理中', escalated:'需复核', archived:'已归档' }
const actions = { reviewing:'受理', escalated:'标记需复核', archived:'归档' }
const empty = { rows:[], cursor:'', ready:false, saving:false, loading:false, loadError:'', error:'' }
Page({
  data:{ ...empty, status:'pending', tabs:Object.keys(labels).map(id=>({id,name:labels[id]})) },
  onLoad(){
    panel.init(this)
    this.unsubscribe=manager.onSessionChange(()=>this.reset())
  },
  reset(){
    this._loadSeq++
    this._saving=false
    this.attempt=null
    this.setData({...empty,status:'pending'})
  },
  onUnload(){this._closed=true;this.unsubscribe();this.reset()},
  onHide(){this.reset()},
  onShow(){return this.load()},
  onPullDownRefresh(){return this.load().finally(()=>wx.stopPullDownRefresh())},
  select(e){
    const status=e.currentTarget.dataset.status
    if(this._saving||(this.data.loading&&this.data.status===status))return
    this.setData({status})
    return this.load()
  },
  more(){if(this.data.cursor&&!this.data.loading)return this.load(true)},
  async load(more=false){
    if(!panel.canRead(this))return
    const seq=++this._loadSeq
    const {status,rows,cursor}=this.data
    this.setData({...empty,loading:true,rows:more===true?rows:[]})
    try{
      const {data}=await request({url:'/thread-reports',query:{status,cursor:more===true?cursor:''}})
      if(!panel.current(this,seq))return
      const items=data.items.map(r=>({id:r.id,short:r.id.slice(0,10),
        channel:r.channel==='hot_food'?'热食':'小卖部',
        time:new Date(Date.parse(r.reportedAt)+28800000).toISOString().slice(0,16).replace('T',' ')}))
      this.setData({rows:more===true?rows.concat(items):items,cursor:data.nextCursor,ready:true})
    }catch(e){
      if(panel.current(this,seq)&&!panel.authHandled(this,e))
        this.setData({rows:[],loadError:e.statusCode===403?'当前账号无运营处置权限':'加载失败，点击重试'})
    }finally{if(panel.current(this,seq))this.setData({loading:false})}
  },
  async decide(e){
    const {id,next}=e.currentTarget.dataset
    if(!panel.canWrite(this)||!actions[next]||!this.data.rows.some(r=>r.id===id))return
    const seq=this._loadSeq
    this._saving=true
    this.setData({saving:true,error:''})
    try{
      const ok=await new Promise(resolve=>wx.showModal({
        title:actions[next]+'这条举报？',content:'编号 '+id.slice(0,10)+'。仅更新处理记录，不发送消息或处罚账号。',
        success:r=>resolve(r.confirm===true),fail:()=>resolve(false)
      }))
      if(!ok||!panel.current(this,seq))return
      if(this.attempt?.id!==id||this.attempt.next!==next)this.attempt={id,next,key:createIdempotencyKey()}
      const {data}=await request({method:'POST',url:'/thread-reports/'+id,data:{status:next},
        headers:{'Idempotency-Key':this.attempt.key}})
      if(!panel.current(this,seq))return
      if(data.id!==id||data.status!==next)throw Error()
      this.attempt=null
    }catch(e){
      if(panel.current(this,seq)&&!panel.authHandled(this,e)){
        if(e.statusCode===403)this.reset()
        this.setData({error:e.statusCode===409?'记录已变化，请刷新':'处理未确认，请刷新后核对'})
      }
      return
    }finally{
      if(panel.current(this,seq)){this._saving=false;this.setData({saving:false})}
    }
    if(panel.current(this,seq))return this.load()
  }
})
