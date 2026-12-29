"use strict";
const fs=require("node:fs"),path=require("node:path"),net=require("node:net");
const {execFileSync}=require("node:child_process"),{once}=require("node:events");
const {randomBytes,createHash}=require("node:crypto");
const {createInterface}=require("node:readline/promises");
const root=__dirname, win=process.platform==="win32", port=18112;
const hex=n=>randomBytes(n).toString("hex");
const check=(ok,msg)=>{if(!ok)throw Object.assign(Error(msg),{code:msg})};
function prepare(dir,ip,appId,run){
  check(ip==="127.0.0.1"&&/^wx[a-f0-9]{16}$/.test(appId),"请检查 AppID 与回环地址");
  fs.cpSync(path.join(root,"templates"),dir,{recursive:true,errorOnExist:true,force:false});
  for(const rel of fs.readdirSync(dir,{recursive:true})){
    if(!/(^|[\\/])(phoneTest\.js|project\.config\.json)$/.test(rel))continue;
    const f=path.join(dir,rel);
    fs.writeFileSync(f,fs.readFileSync(f,"utf8").replaceAll("__APPID__",appId)
      .replaceAll("__RUN__",run));
  }
}
async function newPort(){
  const s=net.createServer();
  s.listen(0,"127.0.0.1");await once(s,"listening");
  const n=s.address().port;
  await new Promise(r=>s.close(r));
  check(n!==5432&&n!==port,"端口冲突，请重试");return n;
}
function bounded(p,ms){
  let timer;
  return Promise.race([p,new Promise((_,bad)=>{
    timer=setTimeout(()=>bad(Object.assign(Error("timeout"),{code:"STAGE_TIMEOUT"})),ms);
  })]).finally(()=>clearTimeout(timer));
}
function safeCode(e){
  return /^[A-Z0-9_]{1,40}$/.test(e?.code||"")?e.code:"FAILED";
}
// This runs only in the new per-run directory. Never patch the shipping templates.
function prepareBuyer(dir){
  const expires=Date.now()+15*60*1000, digests=new Set();
  for(const project of ["customer","dual"]){
    const file=path.join(dir,project,"utils","phoneTest.js");
    const src=fs.readFileSync(file,"utf8");
    const original="if (login) data.invite=await credential(api);";
    check(src.includes(original)&&src.includes('url:"http://127.0.0.1:18112/private-test"'),"LOCAL_TEMPLATE");
    const ticket=hex(32);
    digests.add(createHash("sha256").update(ticket).digest("hex"));
    const code=`if (login) {
    const used=scope+":buyerAttempt";
    let automatic=false;
    try {
      const platform=api.getDeviceInfo?.().platform || api.getSystemInfoSync?.().platform;
      if (platform==="devtools" && path==="/api/v1/auth/wechat" && !api.getStorageSync(used)) {
        api.setStorageSync(used,true);
        automatic=Date.now()<${expires};
      }
    } catch (_) { /* storage unavailable: use manual authentication */ }
    data.invite=automatic ? "${ticket}" : await credential(api);
  }`;
    fs.writeFileSync(file,src.replace(original,code));
    fs.chmodSync(file,0o600);
    // The dual build must wait for the user to choose the customer side.
    if(project==="customer"){
      const entry=path.join(dir,project,"app.js");
      const app=fs.readFileSync(entry,"utf8");
      const hook='require("./utils/phoneTest").clean(wx);';
      check(app.includes(hook),"LOCAL_APP_ENTRY");
      fs.writeFileSync(entry,app.replace(hook,hook+`
    try {
      const phone=require("./utils/phoneTest");
      const platform=wx.getDeviceInfo?.().platform || wx.getSystemInfoSync?.().platform;
      if (platform==="devtools" && wx.getAccountInfoSync().miniProgram.envVersion==="develop"
          && !wx.getStorageSync(phone.scope+":buyerAttempt") && Date.now()<${expires}) {
        require("./utils/auth").ensureSession().catch(()=>wx.showToast({
          title:"本机登录失败，请检查启动窗口后重试",icon:"none"
        }));
      }
    } catch (_) { /* authenticated calls retain their normal manual fallback */ }`));
    }
  }
  // Consume synchronously before any upstream I/O. A failed attempt requires manual login.
  return digest=>Date.now()<expires && digests.delete(digest);
}
// Only emitted into newly generated local projects. The account password stays on the server.
function prepareStaff(dir,passwords){
  const {pin}=JSON.parse(fs.readFileSync(path.join(root,"staff-test.json"),"utf8"));
  check(typeof pin==="string" && /^\d{2,12}$/.test(pin),"LOCAL_PIN_CONFIG");
  const expires=Date.now()+30*60*1000;
  const pending=new Map();
  const labels={qa_shop:"热食 A",qa_shop_b:"热食 B",qa_store:"小卖部",qa_runner:"跑腿员",qa_admin:"运营管理员"};
  for(const project of ["workbench/miniprogram","dual/staff"]){
    const base=path.join(dir,project),entry=path.join(base,"pages/entry/index");
    const tickets={};
    for(const name of Object.keys(labels)){
      check(Object.hasOwn(passwords,name),"LOCAL_ACCOUNT");
      tickets[name]=Array.from({length:16},()=>{
        const ticket=hex(32);
        pending.set(createHash("sha256").update(ticket).digest("hex"),name);
        return ticket;
      });
    }
    const phone=path.join(base,"phoneTest.js");
    const transport=fs.readFileSync(phone,"utf8");
    const marker="if (login) data.invite=await credential(api);";
    check(transport.includes(marker)&&transport.includes('url:"http://127.0.0.1:18112/private-test"'),"LOCAL_TEMPLATE");
    fs.writeFileSync(phone,transport.replace(marker,`if (login) {
    const platform=api.getDeviceInfo?.().platform || api.getSystemInfoSync?.().platform;
    if(platform!=="devtools" || path!=="/api/v1/auth/workbench/login" || !o.data?.localTicket) throw Error("LOCAL_ONLY");
    data.invite=o.data.localTicket;
    data.body={username:o.data.username,localPin:o.data.localPin};
  }`));
    const src=fs.readFileSync(entry+".js","utf8");
    check(src.includes("Page({")&&src.includes("  onInputUsername:"),"LOCAL_ENTRY");
    const page=src.slice(0,src.indexOf("  onInputUsername:"))
      .replace("Page({","const localTickets="+JSON.stringify(tickets)+";\nPage({")
      .replace("noticeText: reasonNotice ? reasonNotice.text : '',","noticeText: '',");
    fs.writeFileSync(entry+".js",page+`
  onUnload(){this._unloaded=true;this._input='';},
  onHide(){this.cancelPin();},
  cancelPin(){
    this._input='';
    this.setData({pendingRole:'',pinError:''});
  },
  editPin(e){
    if(this.data.pendingRole && !this.data.passwordSubmitting)this._input=e.detail.value;
  },
  choose(e){
    if(this._unloaded||this.data.passwordSubmitting||this.data.restoring||sessionStore.getSession())return;
    const username=e.currentTarget.dataset.id;
    if(!Object.prototype.hasOwnProperty.call(localTickets,username))return;
    if(this.data.pendingRole)return;
    this._input='';
    this._rev=manager.sessionRevision();
    this.setData({pendingRole:username,pinTitle:e.currentTarget.dataset.label,noticeText:'',pinError:''});
  },
  async confirmPin(){
    const username=this.data.pendingRole;
    if(!username||this._unloaded||this.data.passwordSubmitting||this.data.restoring)return;
    const revision=this._rev;
    if(sessionStore.getSession()||revision!==manager.sessionRevision())return this.cancelPin();
    const localPin=this._input;
    if(!localPin)return this.setData({pinError:'请输入密码'});
    this._input='';
    this.setData({pinError:''});
    this.setData({passwordSubmitting:true,noticeText:'',activeIdentityId:username});
    try{
      const api=wx.getAccountInfoSync().miniProgram;
      const platform=wx.getDeviceInfo?.().platform || wx.getSystemInfoSync?.().platform;
      if(api.envVersion!=='develop'||platform!=='devtools')throw Error();
      const key=require('../../phoneTest').scope+':staff:'+username;
      const index=Number(wx.getStorageSync(key)||0);
      const localTicket=localTickets[username][index];
      if(Date.now()>=${expires}||!localTicket)throw Error();
      wx.setStorageSync(key,index+1);
      const response=await require('../../api/request').request({method:'POST',url:'/auth/workbench/login',
        auth:false,data:{username,localTicket,localPin}});
      if(this._unloaded||revision!==manager.sessionRevision())return;
      if(response.data?.roleId!==username)throw Error();
      const established=manager.establishPasswordSession(response.data);
      this.cancelPin();
      this.setData({restoring:true});
      this.enterRole(established.session);
    }catch(err){
      if(!this._unloaded&&revision===manager.sessionRevision()&&this.data.pendingRole)
        this.setData({pinError:err.statusCode===403?'密码错误或票据失效，请重试':'登录失败，请检查连接和本轮有效期'});
    }finally{
      if(!this._unloaded)this.setData({passwordSubmitting:false,activeIdentityId:''});
    }
  }
});\n`);
    fs.chmodSync(entry+".js",0o600);
    const buttons=Object.entries(labels).map(([id,label])=>
      `<button hover-class="none" style="width:100%;margin:20rpx 0" bindtap="choose" data-id="${id}" data-label="${label}" disabled="{{passwordSubmitting}}" loading="{{activeIdentityId==='${id}'}}">${label}</button>`).join("\n");
    fs.writeFileSync(entry+".wxml",`<view class="page">
  <brand-header title="H404 工作台" subtitle="本机模拟 · 选择身份登录" />
  <view wx:if="{{noticeText}}" class="notice notice--{{noticeType}}">{{noticeText}}</view>
  <view wx:if="{{restoring}}" class="notice notice--info">正在恢复上次登录…</view>
  <view wx:else class="section login-card">${buttons}</view>
  <view wx:if="{{pendingRole}}" style="position:fixed;inset:0;top:0;right:0;bottom:0;left:0;background:rgba(0,0,0,.38);z-index:99;display:flex;align-items:center;justify-content:center">
    <view style="width:78%;background:white;border-radius:28rpx;padding:34rpx;box-sizing:border-box">
      <view style="text-align:center;font-weight:600">{{pinTitle}} · 验证密码</view>
      <input wx:if="{{!passwordSubmitting}}" password="{{true}}" focus="{{true}}" maxlength="12" placeholder="请输入密码" aria-label="身份密码" confirm-type="done" bindinput="editPin" bindconfirm="confirmPin" style="background:#f6f6f6;border-radius:14rpx;padding:0 20rpx;height:44px;margin:26rpx 0"/>
      <view wx:if="{{pinError}}" style="color:#b71824;font-size:25rpx;margin-bottom:16rpx">{{pinError}}</view>
      <view style="display:flex;gap:16rpx">
        <button style="flex:1;min-height:44px;margin:0" disabled="{{passwordSubmitting}}" bindtap="cancelPin">取消</button>
        <button style="flex:1;min-height:44px;margin:0;background:#c71825;color:white" disabled="{{passwordSubmitting}}" loading="{{passwordSubmitting}}" bindtap="confirmPin">确认</button>
      </view>
    </view>
  </view>
</view>`);
  }
  return (digest,name,entered)=>{
    if(Date.now()>=expires || typeof name!=="string" || pending.get(digest)!==name)return null;
    pending.delete(digest);
    if(entered!==pin)return null;
    return {username:name,password:passwords[name]};
  };
}

async function start(bin,run,cancelled,dir){
  const trace=(label)=>{
    const line=new Date().toISOString()+" "+label;
    console.log(line);
    try{fs.appendFileSync(path.join(run,"progress.log"),line+"\n")}catch{}
  };
  async function stage(name,fn,ms=15000){
    if(cancelled())throw Object.assign(Error("stop"),{code:"STOP_REQUESTED"});
    trace(name+" BEGIN");
    const before=Date.now();
    try{
      const result=await bounded(Promise.resolve().then(fn),ms);
      trace(name+" OK "+(Date.now()-before)+"ms");
      return result;
    }catch(e){trace(name+" "+safeCode(e));throw e}
  }
  const data=path.join(run,"pg"),pw=path.join(run,"pw"),owner=hex(32),password=hex(32);
  const pgport=await stage("PG_PORT",newPort);
  trace("PG 127.0.0.1:"+pgport);
  const env={...process.env};
  for(const k in env)if(/^PG|^DATABASE_URL|^H404_/i.test(k))delete env[k];
  const pg=(file,args)=>execFileSync(path.join(bin,file+(win?".exe":"")),args,
    {env,encoding:"utf8",// A long-lived postmaster must not inherit a captured Node pipe.
     stdio:file==="postgres"?["ignore","pipe","ignore"]:"ignore",
     timeout:file==="initdb"?90000:file==="postgres"?5000:40000,windowsHide:true});
  check(/PostgreSQL\) 17\./.test(pg("postgres",["--version"])),"PG_17_REQUIRED");
  const base=root+"/container/backend/";
  require(base+"db/runtime").simulationOnly();
  check(!process.env.DATABASE_URL&&!process.env.H404_PG_TEST_DATABASE_URL,"DB_OVERRIDE_NOT_ALLOWED");
  const config=Object.fromEntries(fs.readFileSync(root+"/test.env","utf8").split(/\r?\n/)
    .filter(x=>x&&!x.startsWith("#")).map(x=>x.split("=")));
  Object.assign(process.env,config);
  require(base+"db/runtime").simulationOnly();
  require(base+"deploy/config").checkModes(process.env);
  check(process.env.APP_ENV==="test"&&process.env.H404_MOCK_FIXTURES==="0"&&
    process.env.H404_WORKBENCH_ACCOUNTS==="database","需要隔离 TEST");
  const loopbackKey=hex(32);
  check(process.env.H404_MOCK_HOST==="127.0.0.1" && process.env.H404_DB_MODE==="postgres","LOCAL ONLY");
  let internal,front,pool,launched=false;
  function running(){
    try{pg("pg_ctl",["-D",data,"status"]);return true}
    catch(e){if(e.status===3)return false;throw e}
  }
  async function close(){
    trace("STOP BEGIN");
    try {
    for(const s of [front,internal])if(s?.listening){
      await bounded(new Promise(resolve=>{s.close(resolve);s.closeAllConnections()}),3000);
      await bounded(s.drained,3000);
    }
    if(pool)await bounded(pool.end(),3000);
    } finally {
      if(launched){
        try{
          if(running())pg("pg_ctl",["-D",data,"-m","fast","-t","30","-w","stop"]);
          check(!running()&&!fs.existsSync(path.join(data,"postmaster.pid")),"PG_STILL_ACTIVE");
        }catch(e){
          trace("STOP UNCONFIRMED "+safeCode(e));
          fs.writeFileSync(path.join(run,"check-stop"),"Verify this PG directory manually.");
          throw e;
        }
      }
      trace("PG STOPPED");
    }
    trace("STOP OK");
  }
  try{
    fs.writeFileSync(pw,owner+"\n",{flag:"wx",mode:0o600});
    try { await stage("INITDB",()=>pg("initdb",["-D",data,"-U","qa_owner","-E","UTF8","--locale=C","--auth=scram-sha-256","--pwfile="+pw]),95000); }
    finally {fs.unlinkSync(pw)}
    if(!win)fs.appendFileSync(path.join(data,"postgresql.conf"),"\nunix_socket_directories = ''\n");
    await stage("PG_START",()=>{
      launched=true;
      pg("pg_ctl",["-D",data,"-l",path.join(run,"postgres.log"),"-o","-h 127.0.0.1 -p "+pgport+" -c jit=off -c log_min_error_statement=panic","-t","30","-w","start"]);
    },45000);
    const {Client}=require(base+"db/node_modules/pg");
    const client=new Client({host:"127.0.0.1",port:pgport,user:"qa_owner",database:"postgres",password:owner,ssl:false,connectionTimeoutMillis:6000,query_timeout:15000});
    client.on("error",()=>trace("PG_CLIENT_ERROR"));
    try{
      await stage("PG_CONNECT",()=>client.connect(),8000);
      await stage("ROLE",()=>client.query("CREATE ROLE qa_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+password+"'"));
      await stage("DATABASE",()=>client.query("CREATE DATABASE h404_pgtest_local OWNER qa_app TEMPLATE template0"),20000);
    }finally{await bounded(client.end(),3000)}
    process.env.H404_PG_TEST_DATABASE_URL="postgresql://qa_app:"+password+"@127.0.0.1:"+pgport+"/h404_pgtest_local";
    const schema="h404_pgtest_desktop";
    pool=require(base+"db/pool").createPool({test:true,schema});
    await stage("SCHEMA",()=>pool.query("CREATE SCHEMA h404_pgtest_desktop"));
    const migrations=await stage("MIGRATE_28",()=>require(base+"db/migrate").migrate(pool),60000);
    check(migrations.length===28,"迁移清单异常");
    const invites={},passwords={};
    const rows=[["qa_buyer","customer"],["qa_other","customer"],["qa_shop","merchant","mer_hot_a"],
      ["qa_shop_b","merchant","mer_hot_b"],["qa_store","merchant","mer_conv"],["qa_runner","runner"],["qa_admin","admin"]]
      .map(([id,role,scope])=>{
        invites[id]=hex(32);
        if(role!=="customer"){do passwords[id]=hex(16); while(new Set(passwords[id]).size<10)}
        return {id,role,scope,digest:createHash("sha256").update(invites[id]).digest("hex")};
      });
    await stage("PROVISION",()=>require(base+"deploy/phone").provision(pool,rows,passwords),30000);
    // Fresh loopback schema only. The standard seed already created building 1.
    await stage("TEST_BUILDINGS",()=>pool.query(`INSERT INTO buildings(id,campus_id,name,status)
      SELECT 'building_demo_00'||n,'campus_demo',n||'号楼','open' FROM generate_series(2,4) AS n`));
    internal=await stage("INTERNAL_API",()=>require(base+"mock/server").start(0,{testSchema:schema,loopbackKey}));
    const persistence=require(base+"db/pg_orders").createOrderPersistence({db:require(base+"db/dal").createDal(pool)});
    front=require(base+"deploy/phone-gateway").gateway({loopbackKey,port:internal.address().port,rows,persistence,pool,takeBuyer:prepareBuyer(dir),takeStaff:prepareStaff(dir,passwords)});
    check(internal.address().address==="127.0.0.1","API_NOT_LOCAL");
    const handler=front.listeners("request")[0];
    front.removeListener("request",handler);
    front.on("request",(req,res)=>{
      const h=req.headers;
      if(req.socket.remoteAddress!=="127.0.0.1" || req.socket.localAddress!=="127.0.0.1" ||
         h.host!=="127.0.0.1:"+port || h.forwarded || h["x-forwarded-for"] || h["x-forwarded-host"] ||
         (h.origin && h.origin!=="https://servicewechat.com") ||
         req.method!=="POST" || req.url!=="/private-test"){
        res.writeHead(403); res.end(); return;
      }
      handler(req,res);
    });
    front.maxConnections=12;
    await stage("GATEWAY_18112",()=>{front.listen(port,"127.0.0.1");return once(front,"listening")},5000);
    check(front.address().address==="127.0.0.1" && await stage("READINESS",()=>require(base+"deploy/probes").check(pool,"/readyz")),"LOCAL_NOT_READY");
    console.log("仅限本机模拟器。PG",pgport,"内部 API",internal.address().port,"网关",port);
    for(const a of rows.filter(a=>a.role==="customer")) console.log(a.id+" "+a.role+"\n授权码 "+invites[a.id]);
    return close;
  }catch(e){await close();throw e}
}
const signal=path.join(root,"active.run");
// A stop request must not erase the path needed to identify an orphaned PG.
// Public run identifiers prevent accidental reuse. They are not credentials.
const stopFile=id=>path.join(root,"stop-"+id+".request");
function markerText(file){
  const stat=fs.lstatSync(file);
  check(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=8192,"INVALID_RUN_MARKER");
  return fs.readFileSync(file,"utf8");
}
function activeRun(expected){
  try{
    const raw=markerText(signal);
    const {run,id,pid,project}=JSON.parse(raw);
    check(typeof run==="string"&&typeof id==="string"&&/^[a-f0-9]{24}$/.test(id)
      &&Number.isSafeInteger(pid)&&pid>0&&pid<=2147483647&&project===root
      &&process.env.LOCALAPPDATA&&run===path.join(path.resolve(process.env.LOCALAPPDATA),path.basename(run))
      &&/^H404-LOCAL-[a-zA-Z0-9]{6}$/.test(path.basename(run))
      &&fs.lstatSync(run).isDirectory()&&(!expected||expected===raw)
      &&markerText(path.join(run,"run.identity"))===raw
      &&!fs.existsSync(path.join(run,"check-stop")),"INVALID_RUN_MARKER");
    // Signal zero is an existence check only. Never send a termination signal.
    if(pid!==process.pid)process.kill(pid,0);
    return {run,id};
  }catch{throw Object.assign(Error("INVALID_RUN_MARKER"),{code:"INVALID_RUN_MARKER"})}
}
function requested(id){
  const file=stopFile(id);
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return false;
  check(markerText(file)==="STOP","INVALID_STOP_REQUEST");
  return true;
}
async function diagnose(bin){
  // Never connect to, start or stop a database. No secrets or raw log lines.
  const report=(name,ok)=>{
    console.log(name,ok?"OK":"CHECK");
    if(!ok)process.exitCode=1;
  };
  report("NODE_24_PLUS",Number(process.versions.node.split(".")[0])>=24);
  report("PG_BIN_FILES",path.isAbsolute(bin)&&["postgres","initdb","pg_ctl"].every(n=>
    fs.existsSync(path.join(bin,n+(win?".exe":"")))));
  report("DEPS_FILES",["db/node_modules/pg","mock/node_modules/sharp"].every(n=>
    fs.existsSync(path.join(root,"container/backend",n,"package.json"))));
  report("NO_PROXY_OR_DB_OVERRIDE",!process.env.NODE_USE_ENV_PROXY&&!process.execArgv.includes("--use-env-proxy")
    &&!process.env.DATABASE_URL&&!process.env.H404_PG_TEST_DATABASE_URL);
  const probe=net.createServer(socket=>socket.destroy());
  try{
    probe.listen(port,"127.0.0.1");
    await once(probe,"listening");
    report("PORT_18112_FREE",true);
  }catch{report("PORT_18112_FREE",false)}
  finally{if(probe.listening)await new Promise(resolve=>probe.close(resolve))}
  report("NO_ACTIVE_RUN",!fs.existsSync(signal));
  if(fs.existsSync(signal)){
    const {run,id}=activeRun();
    console.log("RUN",path.basename(run),"STOP_REQUESTED",requested(id),
      "PID_FILE",fs.existsSync(path.join(run,"pg","postmaster.pid")),
      "CHECK_STOP",fs.existsSync(path.join(run,"check-stop")));
    console.log("请保留 active.run，按 00-READ-FIRST.md 核对旧轮次。PID 文件不能证明进程仍在运行。");
  }
}
async function cli(){
  check(win||process.platform==="linux","PLATFORM");
  const bin=process.env.PG_BIN||String.raw`C:\Users\li\Downloads\postgresql-17.12-4-windows-x64-binaries\pgsql\bin`;
  if(process.argv[2]==="diagnose")return diagnose(bin);
  if(process.argv[2]==="stop"){
    check(fs.existsSync(signal),"NO_ACTIVE_RUN");
    const {id}=activeRun();
    const request=stopFile(id);
    try{fs.writeFileSync(request,"STOP",{flag:"wx",mode:0o600})}
    catch(e){if(e.code!=="EEXIST"||!requested(id))throw e}
    console.log("已请求停止，请在原窗口确认 PG STOPPED 和 STOP OK。");return;
  }
  if(fs.lstatSync(signal,{throwIfNoEntry:false})){
    activeRun();
    check(false,"ACTIVE_RUN_OR_INVALID_COMMAND");
  }
  check(process.argv[2]==="start","ACTIVE_RUN_OR_INVALID_COMMAND");
  check(!process.env.NODE_USE_ENV_PROXY && !process.execArgv.includes("--use-env-proxy"),"PROXY_NOT_ALLOWED");
  check(path.isAbsolute(bin)&&fs.existsSync(path.join(bin,win?"initdb.exe":"initdb")),"PG_BIN_REQUIRED");
  const rl=createInterface({input:process.stdin,output:process.stdout});
  let appId;
  try { appId=(await rl.question("开发工具测试 AppID: ")).trim() } finally { rl.close() }
  check(/^wx[a-f0-9]{16}$/.test(appId),"INVALID_TEST_APPID");
  const run=fs.mkdtempSync(path.join(path.resolve(process.env.LOCALAPPDATA),"H404-LOCAL-"));
  const dir=path.join(root,"projects-"+path.basename(run));
  prepare(dir,"127.0.0.1",appId,hex(8));
  console.log("本轮数据目录",run,"\n导入目录",dir);
  const id=hex(12);
  const identity=JSON.stringify({run,id,pid:process.pid,project:root});
  fs.writeFileSync(path.join(run,"run.identity"),identity,{flag:"wx",mode:0o600});
  fs.writeFileSync(signal,identity,{flag:"wx",mode:0o600});
  let stopping=false;
  const cancelled=()=>{
    activeRun(identity);
    return stopping||requested(id);
  };
  process.on("SIGINT",()=>{stopping=true});
  try {
    const close=await start(bin,run,cancelled,dir);
    try{
      console.log("保持窗口打开，运行 stop.cmd 结束。最长 3 小时。");
      const end=Date.now()+10800000;
      while(!cancelled()&&Date.now()<end)
        await new Promise(r=>setTimeout(r,800));
    } finally {await close()}
  } finally {
    if(!fs.existsSync(path.join(run,"check-stop"))){
      activeRun(identity);
      if(requested(id))fs.unlinkSync(stopFile(id));
      fs.unlinkSync(signal);
    }
  }
}
if(require.main===module)cli().catch(e=>{
  if(e.code==="INVALID_RUN_MARKER")console.error("无法确认本轮归属或旧版标记。请保留原目录，按 00-READ-FIRST.md 手工核查。");
  console.error("LOCAL TEST 未完成",safeCode(e),"请运行 diagnose.cmd，核对本轮 progress.log。保留 active.run，不要强制结束 postgres。");
  process.exit(1);
});
