"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),net=require("node:net");
const {execFileSync}=require("node:child_process"),{once}=require("node:events");
const {randomBytes,createHash}=require("node:crypto");
const {createInterface}=require("node:readline/promises");
const root=__dirname, win=process.platform==="win32", port=18111;
const hex=n=>randomBytes(n).toString("hex");
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
function privateIP(ip){return net.isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)}
function sameSubnet(ip,mask,peer){
  return privateIP(ip)&&privateIP(peer)&&ip.split(".").every((x,i)=>
    ((Number(x)^Number(peer.split(".")[i]))&Number(mask.split(".")[i]))===0);
}
function addresses(){
  return Object.values(os.networkInterfaces()).flat().filter(a=>!a.internal&&privateIP(a.address));
}
function prepare(dir,ip,appId,run){
  check(privateIP(ip)&&/^wx[a-f0-9]{16}$/.test(appId),"请检查 AppID 与私人 IPv4");
  fs.cpSync(path.join(root,"templates"),dir,{recursive:true,errorOnExist:true,force:false});
  for(const rel of fs.readdirSync(dir,{recursive:true})){
    if(!/(^|[\\/])(phoneTest\.js|project\.config\.json)$/.test(rel))continue;
    const f=path.join(dir,rel);
    fs.writeFileSync(f,fs.readFileSync(f,"utf8").replaceAll("__APPID__",appId)
      .replaceAll("__LAN_IP__",ip).replaceAll("__RUN__",run));
  }
}
function checkProfile(ip){
  check(win&&privateIP(ip),"仅 Windows 私人 IPv4");
  const result=execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",
    "$ErrorActionPreference='Stop';$a=Get-NetIPAddress -AddressFamily IPv4 -IPAddress '"+ip+"';(Get-NetConnectionProfile -InterfaceIndex $a.InterfaceIndex).NetworkCategory.ToString()"],{encoding:"utf8",stdio:["ignore","pipe","pipe"]});
  check(result.trim()==="Private","Windows 网络并非 Private，已拒绝启动。仅在可信私人网络测试。");
}
function secure(front,ip,mask) {
  check(privateIP(ip)&&net.isIPv4(mask)&&mask!=="0.0.0.0","拒绝公网或通配地址");
  const handler=front.listeners("request")[0];
  front.removeListener("request",handler);
  front.on("request",(req,res)=>{
    if(!sameSubnet(ip,mask,req.socket.remoteAddress)||req.headers.host!==ip+":"+port||
       req.headers.forwarded||req.headers["x-forwarded-for"]||req.headers.origin){
      res.writeHead(403);res.end();return;
    }
    if(req.method==="GET"&&req.url==="/lan-check"){
      res.writeHead(200,{"Content-Type":"text/plain","Cache-Control":"no-store"});
      res.end("H404 LAN TEST OK");return;
    }
    handler(req,res);
  });
  front.maxConnections=12;
}
async function newPort(){
  const s=net.createServer();
  s.listen(0,"127.0.0.1");await once(s,"listening");
  const n=s.address().port;
  await new Promise(r=>s.close(r));
  check(n!==5432&&n!==port,"端口冲突，请重试");return n;
}
async function start(bin,local,run,verify){
  const data=path.join(run,"pg"),pw=path.join(run,"pw"),owner=hex(32),password=hex(32);
  const pgport=await newPort();
  const env={...process.env};
  for(const k in env)if(/^PG|^DATABASE_URL|^H404_/i.test(k))delete env[k];
  const pg=(file,args)=>execFileSync(path.join(bin,file+(win?".exe":"")),args,
    {env,encoding:"utf8",stdio:["ignore","pipe","pipe"],windowsHide:true});
  check(/PostgreSQL\) 17\./.test(pg("postgres",["--version"])),"仅验证 PostgreSQL 17，请指定 PG_BIN");
  const base=root+"/container/backend/";
  require(base+"db/runtime").simulationOnly();
  check(!process.env.DATABASE_URL&&!process.env.H404_PG_TEST_DATABASE_URL,"请用无数据库环境变量的新窗口");
  const config=Object.fromEntries(fs.readFileSync(root+"/test.env","utf8").split(/\r?\n/)
    .filter(x=>x&&!x.startsWith("#")).map(x=>x.split("=")));
  delete config.H404_PHONE_ACCESS;
  Object.assign(process.env,config);
  require(base+"db/runtime").simulationOnly();
  require(base+"deploy/config").checkModes(process.env);
  check(process.env.APP_ENV==="test"&&process.env.H404_MOCK_FIXTURES==="0"&&
    process.env.H404_WORKBENCH_ACCOUNTS==="database","需要隔离 TEST");
  let internal,front,pool,launched=false;
  async function close(){
    for(const s of [front,internal])if(s?.listening){
      await new Promise(resolve=>{s.close(resolve);s.closeAllConnections()});
      await s.drained;
    }
    if(pool)await pool.end();
    if(launched)pg("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
    console.log("本轮 TEST 已停止。");
  }
  try{
    fs.writeFileSync(pw,owner+"\n",{flag:"wx",mode:0o600});
    try { pg("initdb",["-D",data,"-U","qa_owner","-E","UTF8","--locale=C","--auth=scram-sha-256","--pwfile="+pw]); }
    finally {fs.unlinkSync(pw)}
    if(!win)fs.appendFileSync(path.join(data,"postgresql.conf"),"\nunix_socket_directories = ''\n");
    pg("pg_ctl",["-D",data,"-l",path.join(run,"postgres.log"),"-o","-h 127.0.0.1 -p "+pgport+" -c jit=off","-w","start"]);
    launched=true;
    const {Client}=require(base+"db/node_modules/pg");
    const client=new Client({host:"127.0.0.1",port:pgport,user:"qa_owner",database:"postgres",password:owner,ssl:false});
    await client.connect();
    try{
      await client.query("CREATE ROLE qa_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+password+"'");
      await client.query("CREATE DATABASE h404_pgtest_lan OWNER qa_app TEMPLATE template0");
    }finally{await client.end()}
    process.env.H404_PG_TEST_DATABASE_URL="postgresql://qa_app:"+password+"@127.0.0.1:"+pgport+"/h404_pgtest_lan";
    const schema="h404_pgtest_mobile";
    pool=require(base+"db/pool").createPool({test:true,schema});
    await pool.query("CREATE SCHEMA h404_pgtest_mobile");
    const migrations=await require(base+"db/migrate").migrate(pool);
    check(migrations.length===28,"迁移清单异常");
    const invites={},passwords={};
    const rows=[["qa_buyer","customer"],["qa_other","customer"],["qa_shop","merchant","mer_hot_a"],
      ["qa_shop_b","merchant","mer_hot_b"],["qa_store","merchant","mer_conv"],["qa_runner","runner"]]
      .map(([id,role,scope])=>{
        invites[id]=hex(32);
        if(role!=="customer"){do passwords[id]=hex(16); while(new Set(passwords[id]).size<10)}
        return {id,role,scope,digest:createHash("sha256").update(invites[id]).digest("hex")};
      });
    await require(base+"deploy/phone").provision(pool,rows,passwords);
    internal=await require(base+"mock/server").start(0,{testSchema:schema});
    const persistence=require(base+"db/pg_orders").createOrderPersistence({db:require(base+"db/dal").createDal(pool)});
    front=require(base+"deploy/phone-gateway").gateway({port:internal.address().port,rows,persistence,pool});
    if(verify){
      front.listen(0,"127.0.0.1");await once(front,"listening");
      await verify({front,invites,passwords,pool,pgport});
      await close();return;
    }
    checkProfile(local.address);
    secure(front,local.address,local.netmask);
    front.listen(port,local.address);await once(front,"listening");
    const url="http://"+local.address+":"+port+"/readyz";
    check((await fetch(url,{signal:AbortSignal.timeout(4000)})).ok,"健康检查失败");
    console.log("TEST 就绪。请用手机浏览器打开 "+url.replace("/readyz","/lan-check")+"，再导入本轮 dual 目录。");
    for(const a of rows) console.log(a.id+" "+(a.scope||a.role)+(passwords[a.id]?" 密码 "+passwords[a.id]:"")+"\n授权码 "+invites[a.id]);
    return close;
  } catch(e){await close();throw e}
}
module.exports={start,prepare,secure,privateIP,sameSubnet};
const signal=path.join(root,"active.run");
async function cli(){
  check(win,"Windows only");
  if(process.argv[2]==="stop"){
    check(fs.existsSync(signal),"没有活动运行标记。");
    fs.writeFileSync(signal,"STOP");console.log("已请求停止，请在启动窗口核对。");return;
  }
  const choices=addresses();
  console.log("本机私人 IPv4 候选",choices.map(x=>x.address).join(", "));
  if(process.argv[2]==="diagnose"){
    for(const a of choices){
      try{checkProfile(a.address);console.log(a.address,"Private");}catch{console.log(a.address,"未确认 Private")}
      try {const r=await fetch("http://"+a.address+":"+port+"/readyz",{signal:AbortSignal.timeout(1500)});
        console.log(a.address,"GET /readyz",r.status)} catch{console.log(a.address,"未连接")}
    }
    return;
  }
  check(!fs.existsSync(signal),"已有运行标记，先停止并检查上次进程。");
  const rl=createInterface({input:process.stdin,output:process.stdout});
  let bin,ip,appId;
  try{
    bin=(process.env.PG_BIN||await rl.question("PG_BIN (PostgreSQL 17\\bin): ")).trim().replace(/^"|"$/g,"");
    check(path.isAbsolute(bin)&&fs.existsSync(path.join(bin,"initdb.exe")),"PG_BIN 无效");
    ip=(await rl.question("可信私人网络 IPv4: ")).trim();
    checkProfile(ip);
    appId=(await rl.question("测试小程序 AppID: ")).trim();
  }finally{rl.close()}
  const local=choices.find(x=>x.address===ip);
  check(local&&privateIP(ip),"请选择上方列出的地址");
  const run=fs.mkdtempSync(path.join(process.env.LOCALAPPDATA,"H404-LAN-"));
  const dir=path.join(root,"projects-"+path.basename(run));
  prepare(dir,ip,appId,hex(8));
  console.log("微信开发者工具项目目录",dir,"\n隔离 TEST 目录",run);
  fs.writeFileSync(signal,run,{flag:"wx"});
  let stopping=false;
  process.on("SIGINT",()=>{stopping=true});
  try {
    const close=await start(bin,local,run);
    try{
      console.log("保持此窗口打开，按 Ctrl+C 或运行 stop.cmd 结束。最长 3 小时。");
      const end=Date.now()+10800000;
      let next=0;
      while(!stopping&&Date.now()<end&&fs.readFileSync(signal,"utf8")===run){
        if(Date.now()>next){checkProfile(ip);next=Date.now()+30000}
        await new Promise(r=>setTimeout(r,800));
      }
    } finally {await close()}
  } finally {fs.unlinkSync(signal)}
}
if(require.main===module)cli().catch(e=>{
  console.error("TEST 启动或运行失败。",e.code||"请核对 PG_BIN、私人网络、端口和环境设置。");
  if(!e.cmd&&!e.query&&!e.code&&e.message.length<90)console.error(e.message);
  process.exitCode=1;
});
