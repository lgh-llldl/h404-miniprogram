"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
test("E03 HTTP accounts: assigned role, throttle, reset, revoke, disable",async t=>{
  const {db,api,url}=await require("./workbench_server").setup(t,"0",undefined,false,{
    H404_WORKBENCH_ACCOUNTS:"database",H404_ACCOUNT_MANAGERS:"mgr_e03"});
  await db.query("INSERT INTO users(id,status) VALUES('mgr_e03','active'),('staff_e03','active')");
  await db.query("INSERT INTO user_roles(id,user_id,role,scope_id) VALUES('mgr_role','mgr_e03','admin',NULL),('staff_role','staff_e03','merchant','mer_hot_a')");
  await require("../pg_auth").bind(db,"merchant","staff_e03","mer_hot_a");
  const manager="test."+randomUUID();
  await db.query("INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at) VALUES($1,'mgr_role','mock','mock',false,now()+interval '1 hour')",[createHash("sha256").update(manager).digest("hex")]);
  const username="staff.account", password=randomUUID(), next=randomUUID();
  const update=(action,password)=>api(manager,"/admin/workbench/accounts",{action,roleId:"staff_role",username,password});
  const login=(password,status=200)=>api(null,"/auth/workbench/login",{username,password},status);
  await update("create",password);
  // Independent accounts reject both a password-only request and the demo's reserved names.
  await api(null,"/auth/workbench/login",{role:"admin",password:"11"},400);
  for (const {username} of require("../workbench_password").listDemoAccounts()) {
    await api(null,"/auth/workbench/login",{username,password:"11"},401);
  }
  await login("11",401);
  // Drive the actual workbench client against the isolated PG HTTP server.
  const storage = new Map();
  const origin = new URL(url()).origin;
  global.wx = {
    getAccountInfoSync: () => ({miniProgram:{envVersion:"develop"}}),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key,value) => storage.set(key,value),
    removeStorageSync: key => storage.delete(key),
    getStorageInfoSync: () => ({keys:[...storage.keys()]}),
    request({url,method,header,data,success,fail}) {
      fetch(origin + new URL(url).pathname, {
        method, headers:header, body:method==="GET" ? undefined : JSON.stringify(data),
        redirect:"error",signal:AbortSignal.timeout(5000)
      }).then(async r => ({statusCode:r.status,data:await r.json()})).then(success,fail);
    }
  };
  t.after(()=>{delete global.wx;});
  const client=require("../../workbench/miniprogram/api/auth");
  const {data:first}=await client.passwordLogin({username,password});
  const {session}=require("../../workbench/miniprogram/session/manager").establishPasswordSession(first);
  assert.equal(session.expiresAt,Date.parse(first.sessionExpiresAt));
  assert.equal((await client.currentSession(session.token)).data.actorId,first.actorId);
  assert.equal(first.expiresIn,2592000);
  assert.equal(first.merchantId,"mer_hot_a");
  await api(first.token,"/admin/workbench/accounts",{action:"reset",username,password:next},403);
  await api(null,"/auth/workbench/login",{username:"admin",password},401);
  for(let i=0;i<5;i++)await login(randomUUID(),401);
  await login(password,429);
  await update("reset",next);
  await api(first.token,"/auth/me",null,401);
  await login(password,401);
  const second=await login(next);
  await update("revoke");
  await api(second.token,"/auth/me",null,401);
  const last=await login(next);
  await update("disable");
  await api(last.token,"/auth/me",null,401);
  await login(next,401);
});
