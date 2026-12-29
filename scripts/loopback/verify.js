"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict"),path=require("node:path");
const net=require("node:net"),http=require("node:http"),{once}=require("node:events");
const {spawn,execFileSync}=require("node:child_process");
const cwd=fs.realpathSync(process.env.LOCAL_PACKAGE);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const random=n=>require("node:crypto").randomBytes(n).toString("hex");
const buyerId="wx1111111111111111",staffId=buyerId;
let previousTicket;
async function exercise(root,invites,passwords,internal){
  const t={diagnostic:console.log};
  const wrong=await new Promise((resolve,reject)=>{
    http.get("http://127.0.0.1:18112/private-test",{method:"POST",headers:{Host:"example.invalid"}},r=>{
      r.resume();resolve(r.statusCode);
    }).on("error",reject);
  });
  assert.equal(wrong,403);
  assert.equal((await fetch("http://127.0.0.1:"+internal+"/api/v1/orders")).status,403);
  console.log("wrong Host and direct API denied");
  let completed=0;
  for(const dual of [true,false]){
    const customer=root+(dual?"/dual/":"/customer/"),wb=dual?customer+"staff/":root+"/workbench/miniprogram/";
    let appId=buyerId;
  async function rpc(data){
    const r=await fetch("http://127.0.0.1:18112/private-test",
      {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});
    return r.json();
  }
  const get=path=>rpc({path:"/api/v1/"+path,method:"GET",authorization:"Bearer mock-customer-usr_customer_demo"});
  assert.equal((await get("orders")).statusCode,401);
  for(const p of ["mock/reset","webhooks/wechatpay","auth/workbench","orders/../mock/reset","admin/workbench/accounts"])
    assert.equal((await get(p)).statusCode,403);
  assert.equal((await rpc({method:"POST",path:"/api/v1/auth/wechat",invite:random(32)})).statusCode,403);
  const store=new Map();
  let creation,lastComplete,id="qa_buyer", direct=0;
  let prompts=0,autoTicket,staffRequest;
  const files=new Map();
  global.wx={getDeviceInfo:()=>({platform:"devtools"}),env:{USER_DATA_PATH:"wxfile://usr"},getFileSystemManager:()=>({
    writeFileSync:(name,b64)=>files.set(name,b64),unlinkSync:name=>files.delete(name)}),
    showActionSheet:o=>o.success({tapIndex:0}),request(o){
      assert.equal(o.url,"http://127.0.0.1:18112/private-test");
      assert.equal(o.method,"POST");direct++;
      if(o.data.path==="/api/v1/auth/workbench/login")staffRequest=o.data;
      if(o.data.path==="/api/v1/auth/wechat"&&!autoTicket)autoTicket=o.data.invite;
      if(o.data.path==="/api/v1/orders"&&o.data.method==="POST")creation=o.data;
      if(o.data.path.endsWith("/complete")) lastComplete=o.data;
      rpc(o.data).then(data=>o.success({statusCode:200,data}),o.fail)
    },login(){assert.fail("real login")},
    getAccountInfoSync:()=>({miniProgram:{envVersion:"develop",appId}}),
    showModal:o=>{if(o.editable)prompts++;o.success({confirm:true,content:invites[id]})},
    setStorageSync:(k,v)=>store.set(k,v),getStorageSync:k=>store.get(k),removeStorageSync:k=>store.delete(k),
    cloud:null};
  const auth=require(customer+"utils/auth"),vip=require(customer+"utils/vip"),staff=require(wb+"api/auth"),
    sessions=require(wb+"session/session"),merchant=require(wb+"api/merchant"),runner=require(wb+"api/runner");

  const manager=require(wb+"session/manager");
  let entry;
  global.Page=p=>entry=p;
  require(wb+"pages/entry/index");
  wx.redirectTo=o=>{assert.ok(o.url)};
  function page(){
    const p={...entry,data:{...entry.data},setData(d){Object.assign(this.data,d)}};
    p.onLoad({});
    p.onShow();
    return p;
  }
  const tap=name=>({currentTarget:{dataset:{id:name}}});
  async function login(name){
    appId=staffId;id=name;
    if(sessions.getSession())await manager.logout();
    assert.ok(!sessions.getSession());
    const p=page(), before=prompts,n=direct;
    await Promise.all([p.choose(tap(name)),p.choose(tap(name))]);
    assert.equal(direct,n);
    p.editPin({detail:{value:JSON.parse(fs.readFileSync(path.join(cwd,"staff-test.json"))).pin}});
    await Promise.all([p.confirmPin(),p.confirmPin()]);
    assert.equal(prompts,before);
    assert.equal(direct,n+1);
    assert.ok(sessions.getSession(),p.data.noticeText);
    assert.equal(staffRequest.body.username,name);
    assert.equal((await rpc(staffRequest)).statusCode,403);
    assert.equal((await rpc({...staffRequest,body:{username:"qa_buyer"}})).statusCode,403);
    console.log("PIN verified",name,"double click blocked, replay denied");
  }
  const attempt=invite=>rpc({method:"POST",path:"/api/v1/auth/wechat",invite});
  if(previousTicket)assert.equal((await attempt(previousTicket)).statusCode,403);
  const info=wx.getAccountInfoSync;
  wx.getAccountInfoSync=()=>({miniProgram:{envVersion:"release",appId}});
  await assert.rejects(auth.ensureSession());
  wx.getAccountInfoSync=info;
  assert.equal(direct,0);
  let app;
  if(!dual){
    global.App=config=>{app=config};
    require(customer+"app.js");
    app.onLaunch();
    for(let i=0;i<100&&!auth.getSession();i++)await wait(30);
    assert.equal(auth.getSession()?.userId,"qa_buyer");
    console.log("App.onLaunch established buyer session");
  }
  await Promise.all([auth.ensureSession(),auth.ensureSession()]);
  assert.equal(auth.getSession().userId,"qa_buyer");
  assert.equal(prompts,0);
  assert.ok(autoTicket&&autoTicket!==invites.qa_buyer);
  assert.equal((await attempt(autoTicket)).statusCode,403);
  previousTicket=autoTicket;
  console.log("customer auto login: zero prompts, release blocked, replay denied");
  const beforeStaff=direct;
  wx.getDeviceInfo=()=>({platform:"android"});
  {const p=page();p.choose(tap("qa_admin"));p.editPin({detail:{value:"wrong"}});await p.confirmPin();}
  wx.getDeviceInfo=()=>({platform:"devtools"});
  wx.getAccountInfoSync=()=>({miniProgram:{envVersion:"release",appId}});
  {const p=page();p.choose(tap("qa_admin"));p.editPin({detail:{value:"wrong"}});await p.confirmPin();}
  wx.getAccountInfoSync=info;
  await page().choose(tap("qa_buyer"));
  assert.equal(beforeStaff,direct);
  assert.ok(!sessions.getSession());
  await login("qa_shop_b");
  await assert.rejects(staff.passwordLogin({username:"qa_shop",password:"123456"}));
  if(dual){global.App=config=>{app=config};require(customer+"app.js");app.onLaunch()}
  global.getApp=()=>app;
  global.getCurrentPages=()=>[{route:"pages/checkout/checkout"},{}];
  wx.showToast=()=>{};
  let previous;
  for(const [channel,skuId,shop,quantity] of [["hot_food","sku_hot_a_800","qa_shop",2],["convenience","shop-noodles::普通桶","qa_store",5]]){
    await login(shop);
    await merchant.updateAcceptMode({acceptMode:"manual"});
    appId=buyerId;id="qa_buyer";
    const number=String(completed+1), building="building_demo_00"+number;
    let addressPage,back=0;
    wx.navigateBack=()=>back++;
    global.Page=p=>{addressPage=p};
    const file=customer+"pages/address/address";
    delete require.cache[require.resolve(file)];
    require(file);
    addressPage.setData=d=>Object.assign(addressPage.data,d);
    addressPage.onLoad({next:"checkout"});
    addressPage.pickDorm({currentTarget:{dataset:{index:completed}}});
    addressPage.onRoom({detail:{value:"456"}});
    addressPage.onPhone({detail:{value:"13800138000"}});
    addressPage.pickBed({currentTarget:{dataset:{bed:number}}});
    await addressPage.save();
    assert.equal(back,1);
    const address=app.globalData.address;
    assert.equal(address.dorm,number+"号楼");
    assert.equal(address.bed,number);
    if(previous)assert.deepEqual((await vip.request("/orders/"+previous.id)).address,previous.snapshot);
    let q;
    if(channel==="hot_food"){
      const checkout={data:{readyKind:"ready",cart:[{id:skuId,num:quantity}],plan:{channel},buyPass:false},
        setData(d){Object.assign(this.data,d)}};
      await require(customer+"utils/cartReview").refreshQuote.call(checkout);
      assert.equal(checkout._request.addressId,address.addressId);
      q=checkout.data.quote;
    }else q=await vip.request("/checkout/quote",{channel,preview:true,addressId:address.addressId,items:[{skuId,quantity}]});
    assert.equal(auth.getSession().userId,"qa_buyer");
    const {orderId,status}=await vip.pay({},{quoteId:q.quoteId,agreed:true},q.totalFen);
    assert.equal(status,"succeeded");
    previous={id:orderId,snapshot:(await vip.request("/orders/"+orderId)).address};
    assert.equal(previous.snapshot.buildingId,building);
    assert.equal(previous.snapshot.bedLabel,number);
    const replay=await rpc(creation);
    assert.ok([200,201].includes(replay.statusCode));
    assert.equal(replay.data.data.orderId,orderId);
    await login(shop);
    const row=(await merchant.getOrders()).data.items.find(r=>r.orderId===orderId);
    assert.equal(row.kitchenStatus,"pending");
    await merchant.submitOrder(row.merchantOrderId,"accept","",random(16));
    assert.equal((await merchant.getOrders()).data.items.find(r=>r.orderId===orderId).kitchenStatus,"accepted");
    wx.setNavigationBarTitle=()=>{};
    async function chat(file,params,text) {
      let page;
      global.Page=p=>{page=p};
      delete require.cache[require.resolve(file)];
      require(file);
      page.setData=v=>Object.assign(page.data,v);
      try {
        page.onLoad(params);
        await page.onShow();
        assert.equal(page.data.error,"");
        page.edit({detail:{value:text}});
        await Promise.all([page.send(),page.send()]);
        assert.equal(page.data.error,"");
        assert.equal(page.data.messages.filter(m=>m.text===text).length,1);
        return page.id;
      } finally {page.onUnload();}
    }
    const threadId=await chat(wb+"pages/inbox/detail",{orderId,role:"merchant",ref:row.merchantOrderId},"商品已备好");
    appId=buyerId;
    await chat(customer+"pages/inbox/detail",{threadId},"谢谢");
    assert.equal((await vip.request("/order-threads/"+threadId+"/reports",{seq:1},random(16))).received,true);
    appId=staffId;
    const messages=await require(wb+"api/request").request({url:"/order-threads/"+threadId+"/messages?limit=10"});
    assert.deepEqual(messages.data.items.map(x=>x.text),["商品已备好","谢谢"]);
    await merchant.submitOrder(row.merchantOrderId,"ready","",random(16));
    const old=sessions.getSession().token;
    await manager.logout();
    assert.equal((await rpc({method:"GET",path:"/api/v1/merchant/orders",authorization:"Bearer "+old})).statusCode,401);
    await login("qa_runner");
    const task=(await runner.getAvailableTasks({channel})).data.items[0];
    await runner.claim([task.taskId]);
    await runner.act(task,"pickup",row.orderNo,row);
    await runner.act(task,"depart");
    const detail=(await require(wb+"api/request").request({url:"/deliveries/"+task.taskId})).data;
    assert.equal(detail.address.buildingId,building);
    assert.equal(detail.address.bedLabel,number);
    console.log("address Page, paid snapshot and assigned runner matched building/bed",number);
    const upload=await runner.uploadDeliveryProof(task.taskId,{contentType:"image/png",
      dataBase64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="});
    const photo=upload.data.proofPhotoUrl;
    await runner.act({...task,pickedStores:detail.items},"complete",photo);
    assert.equal((await rpc(lastComplete)).statusCode,200);
    assert.equal((await rpc({...lastComplete,key:random(16)})).statusCode,409);
    const admin=require(wb+"api/admin");
    await assert.rejects(admin.getFinanceLedger(),e=>e.statusCode===403);
    const req=require(wb+"api/request").request;
    const pending=()=>req({url:"/thread-reports",query:{status:"pending"}});
    await assert.rejects(pending(),e=>e.statusCode===403);
    await login("qa_admin");
    await assert.rejects(req({method:"POST",url:"/admin/refunds/not-real/approve",data:{reason:"模拟鉴权"},headers:{"Idempotency-Key":random(16)}}),e=>e.statusCode===403);
    const queue=(await pending()).data.items;
    assert.equal(queue.length,1);
    assert.doesNotMatch(JSON.stringify(queue),/商品已备好|谢谢|qa_buyer/);
    for(const status of ["reviewing","archived"]){
      const decision={method:"POST",url:"/thread-reports/"+queue[0].id,data:{status},headers:{"Idempotency-Key":random(16)}};
      for(let i=0;i<2;i++)assert.equal((await req(decision)).data.status,status);
    }
    assert.equal((await pending()).data.items.length,0);
    console.log("order replay same ID, report runner denied, admin review/archive replay OK");
    assert.ok((await admin.getOrders()).data.items.some(o=>o.orderId===orderId));
    const ledger=(await admin.getFinanceLedger()).data.items;
    assert.equal(ledger.filter(o=>o.entry_type==="runner_payable").length,++completed);
    console.log("admin verified order; same-key replay 200, new-key 409; runner_payable count",completed);
    appId=buyerId;
    assert.equal((await vip.request("/orders/"+orderId)).deliveryStatus,"delivered");
    const page={data:{items:[]},setData(){}};
    const batch=await require(customer+"utils/proofBatch").begin(page);
    const filename=await require(customer+"utils/privateProof")(photo,batch);
    assert.ok(files.get(filename)?.startsWith("iVBOR"));
    id="qa_other";
    await auth.loginWithWechat();
    assert.equal(files.size,0);
    await assert.rejects(vip.request("/orders/"+orderId));
    assert.equal((await rpc({path:photo,method:"GET",authorization:"Bearer "+auth.getSession().token})).statusCode,404);
    assert.equal(await require(customer+"utils/privateProof")(photo),"");
    id="qa_buyer";await auth.loginWithWechat();
    t.diagnostic(channel+" manual acceptance, delivered, bidirectional messages, owner-only proof, account switch cleanup");
  }
  assert.ok(direct>10);
  const before=prompts;
  await auth.logout();
  assert.ok(!auth.getSession());
  if(app){
    const calls=direct;
    app.onLaunch();
    await wait(50);
    assert.equal(direct,calls);
    assert.ok(!auth.getSession());
  }
  id="qa_other";
  await auth.ensureSession();
  assert.equal(prompts,before+1);
  assert.equal(auth.getSession().userId,"qa_other");
  console.log("explicit logout: manual only, other customer isolated");
  const count=direct;
  wx.getAccountInfoSync=()=>({miniProgram:{envVersion:"release",appId}});
  await assert.rejects(vip.request("/orders"));
  appId=staffId;
  await assert.rejects(runner.getTrips());
  assert.equal(direct,count);
  }

}
async function launch(which){
  const base=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"h404 cloud "));
  const env={PATH:process.env.PATH,HOME:base,PG_BIN:process.env.PG_BIN,LOCALAPPDATA:base};
  assert(!fs.existsSync(path.join(cwd,"active.run")));
  const blocker=which==="conflict"?net.createServer():null;
  if(blocker){blocker.listen(18112,"127.0.0.1");await once(blocker,"listening")}
  const args=["loopback.js","start"];
  if(which==="timeout"){
    const stub=path.join(base,"stall.js");
    fs.writeFileSync(stub,'require(process.cwd()+"/container/backend/db/node_modules/pg").Client.prototype.connect=()=>new Promise(()=>{});');
    args.unshift("--require",stub);
  }
  if(which==="seed"){
    const stub=path.join(base,"seed-fail.js");
    fs.writeFileSync(stub,'require(process.cwd()+"/container/backend/deploy/phone").provision=async()=>{throw Object.assign(Error("do-not-print-synthetic-secret"),{code:"SEED_TEST"})};');
    args.unshift("--require",stub);
  }
  const child=spawn(process.execPath,args,{cwd,env,stdio:["pipe","pipe","pipe"]});
  let output="";
  child.stdout.setEncoding("utf8").on("data",s=>output+=s);
  child.stderr.resume();
  child.stdin.end(buyerId+"\n");
  const exited=once(child,"exit");
  const deadline=Date.now()+140000;
  let dir;
  try{
    if(which==="cancel"){
      while(!output.includes("PG_START OK")&&child.exitCode===null&&Date.now()<deadline)await wait(20);
      execFileSync(process.execPath,["loopback.js","stop"],{cwd,env,stdio:"ignore"});
    }
    while(!output.includes("保持窗口打开")&&child.exitCode===null&&Date.now()<deadline)await wait(100);
    dir=path.join(base,fs.readdirSync(base).find(n=>n.startsWith("H404-LOCAL-")));
    if(which==="normal"){
      assert.ok(output.includes("保持窗口打开"),"startup failed");
      const diag=require("node:child_process").spawnSync(process.execPath,["loopback.js","diagnose"],{cwd,env,encoding:"utf8"});
      assert.equal(diag.status,1);
      assert.match(diag.stdout,/PORT_18112_FREE CHECK/);
      assert.match(diag.stdout,/NO_ACTIVE_RUN CHECK/);
      assert.match(diag.stdout,/PID_FILE true/);
      assert.doesNotMatch(diag.stdout,/qa_|[a-f0-9]{32}/);
      console.log("diagnose active: occupied, PID file, no credentials");
      const invites={},passwords={};
      for(const m of output.matchAll(/(qa_\w+) \w+(?: 密码 ([a-f0-9]{32}))?\r?\n授权码 ([a-f0-9]{64})/g)){
        invites[m[1]]=m[3];passwords[m[1]]=m[2];
      }
      assert.equal(Object.keys(invites).length,2);
      await exercise(path.join(cwd,"projects-"+path.basename(dir)),invites,passwords,Number(output.match(/内部 API (\d+)/)[1]));
    }
  }finally{
    if(child.exitCode===null&&fs.existsSync(path.join(cwd,"active.run")))
      execFileSync(process.execPath,["loopback.js","stop"],{cwd,env,stdio:"ignore"});
    const [code]=await exited;
    if(blocker)blocker.close();
    const log=fs.readFileSync(path.join(dir,"progress.log"),"utf8");
    console.log(which,"exit",code,log);
    assert.ok(!/[a-f0-9]{32}/.test(log));
    assert.ok(!fs.existsSync(path.join(dir,"pg/postmaster.pid")));
    assert.ok(!fs.existsSync(path.join(cwd,"active.run")));
    assert.match(log,/STOP OK/);
    assert.equal(code,which==="normal"?0:1);
    if(which==="cancel")assert.ok(!log.includes("GATEWAY_18112 OK"));
    if(which==="seed"){assert.match(log,/PROVISION SEED_TEST/);assert.ok(!log.includes("do-not-print"));}
    if(which==="timeout")assert.match(log,/PG_CONNECT STAGE_TIMEOUT/);
    if(which==="conflict")assert.match(log,/GATEWAY_18112 EADDRINUSE/);
    const pgport=+log.match(/PG 127.0.0.1:(\d+)/)[1];
    for(const port of [pgport,18112]){
      const s=net.createServer();s.listen(port,"127.0.0.1");await once(s,"listening");s.close();
    }
    const marker=JSON.parse(fs.readFileSync(path.join(dir,"run.identity"),"utf8"));
    assert.equal(marker.run,dir);
    assert.equal(marker.pid,child.pid);
    assert.ok(!fs.existsSync(path.join(cwd,"stop-"+marker.id+".request")));
    const diag=execFileSync(process.execPath,["loopback.js","diagnose"],{cwd,env,encoding:"utf8"});
    assert.match(diag,/PORT_18112_FREE OK/);
    assert.match(diag,/NO_ACTIVE_RUN OK/);
    console.log("PG and gateway ports released, diagnose clean");
    fs.rmSync(base,{recursive:true,force:true});
  }
}
(async()=>{for(const mode of process.argv.slice(2))await launch(mode)})().catch(e=>{
 console.error(e.name,e.code,e.statusCode,e.stack?.split("\n").filter(x=>x.trim().startsWith("at ")).slice(0,4));
 process.exitCode=1;
});
