"use strict";
// Generated TEST builds replace only this non-secret routing descriptor.
const target = null;
const base = "https://private-test.invalid/api/v1";
const scope = target ? ":" + target.env + ":" + target.service : "";
let ready;
function client(api) {
  const mini = api.getAccountInfoSync().miniProgram;
  if (!["develop","trial"].includes(mini.envVersion) || !api.cloud ||
      mini.appId !== target.appId || !target.env || !target.service) throw Error("TEST_DISABLED");
  if (!ready) ready = (async () => {
    const c = target.owner ? new api.cloud.Cloud({resourceAppid:target.owner,resourceEnv:target.env}) : api.cloud;
    await c.init(target.owner ? undefined : {env:target.env});
    return c;
  })().catch(err=>{ready=null;throw err;});
  return ready;
}
function credential(api) {
  return new Promise((resolve,reject)=>api.showModal({
    title:"私有 TEST · 仅限合成数据",editable:true,placeholderText:"粘贴个人测试授权码",
    success:r=>r.confirm && /^[a-f0-9]{64}$/.test(r.content||"") ? resolve(r.content) : reject(Error("TEST_DENIED")),
    fail:reject
  }));
}
async function send(api,o) {
  if (!o.url.startsWith(base+"/")) throw Error("TEST_PATH");
  const c=await client(api);
  const path=o.url.slice(base.length-7);
  const login=["/api/v1/auth/wechat","/api/v1/auth/workbench/login"].includes(path);
  const h=o.header||{};
  const data={path,method:o.method||"GET",body:o.data,authorization:h.Authorization,key:h["Idempotency-Key"]};
  if (login) data.invite=await credential(api);
  let timer;
  try {
    const r=await Promise.race([
      c.callContainer({...(target.owner?{}:{config:{env:target.env}}),
        path:"/private-test",method:"POST",header:{"X-WX-SERVICE":target.service,"content-type":"application/json"},data}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("TIMEOUT")),15000);})
    ]);
    if (typeof r.data==="string") r.data=JSON.parse(r.data);
    if (r.statusCode!==200 || !Number.isInteger(r.data?.statusCode) || !r.data.data) throw Error("TEST_RESPONSE");
    return r.data;
  } finally { clearTimeout(timer); }
}
function request(api,o) {
  if (!target) return api.request(o);
  send(api,o).then(o.success,()=>o.fail({errMsg:"私有 TEST 连接或授权失败"}));
}
module.exports={enabled:!!target,base,scope,request};
