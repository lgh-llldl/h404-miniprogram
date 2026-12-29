const auth=require('../../utils/auth')
const vip=require('../../utils/vip')
exports.staff=false
exports.session=async()=>{
  const s=await auth.ensureSession()
  return {valid:()=>auth.getSession()?.token===s.token && !auth.isSessionExpired(s),
    watch:auth.onSessionChange, request:(path,data,key)=>vip.request(path,data,key,s)}
}
