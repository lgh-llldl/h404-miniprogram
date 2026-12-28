const manager=require('../../session/manager')
const api=require('../../api/request')
exports.staff=true
exports.session=async()=>{
  const revision=manager.sessionRevision()
  return {valid:()=>revision===manager.sessionRevision(),
    async request(url,data,key){
      const r=await api.request({url,method:data?'POST':'GET',data,headers:key?{'Idempotency-Key':key}:{}})
      if(r.statusCode===202) throw {statusCode:202}
      return r.data
    }}
}
