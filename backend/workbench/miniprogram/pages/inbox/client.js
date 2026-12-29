const manager=require('../../session/manager')
const store=require('../../session/session')
const api=require('../../api/request')
exports.staff=true
exports.session=async()=>{
  const revision=manager.sessionRevision()
  const owner=store.getSession()
  if(!owner||store.isSessionExpired(owner))throw {statusCode:401}
  return {watch:manager.onSessionChange,valid:()=>revision===manager.sessionRevision()&&store.getSession()?.token===owner.token&&!store.isSessionExpired(owner),
    async request(url,data,key){
      const r=await api.request({url,method:data?'POST':'GET',data,headers:key?{'Idempotency-Key':key}:{}})
      if(r.statusCode===202) throw {statusCode:202}
      return r.data
    }}
}
