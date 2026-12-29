"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const fs=require("node:fs"),crypto=require("node:crypto"),{once}=require("node:events");
const {isolated}=require("../backend/db/tests/isolated");
const {gateway}=require("../backend/deploy/phone-gateway");
const phone=require("../backend/deploy/phone");
const random=n=>crypto.randomBytes(n).toString("hex");
const config=Object.fromEntries(fs.readFileSync("backend/deploy/phone.env.example","utf8").split("\n")
  .filter(x=>x && !x.startsWith("#")).map(x=>x.split("=")));
const invites={},passwords={};
const rows=[["qa_buyer","customer"],["qa_other","customer"],["qa_shop","merchant","mer_hot_a"],
 ["qa_store","merchant","mer_conv"],["qa_runner","runner"]].map(([id,role,scope])=>{
  invites[id]=random(32);passwords[id]=random(16);
  return {id,role,scope,digest:crypto.createHash("sha256").update(invites[id]).digest("hex")};
});
const env={...config,TEST_ACCOUNTS:JSON.stringify(rows),TEST_PG_IP:"10.0.0.2",TEST_PG_TLS_NAME:"test.example",
  TEST_PG_PASSWORD:random(24),TEST_PG_CA:"-----BEGIN CERTIFICATE-----"};
test("private configuration rejects prod, fixtures, live settings and public PG",()=>{
  phone.validate(env);
  const p=phone.connect(env);
  assert.equal(p.options.ssl.rejectUnauthorized,true);
  assert.equal(p.options.ssl.servername,env.TEST_PG_TLS_NAME);
  assert.equal(p.options.database,"h404_phone_test");
  p.end();
  for (const bad of [{APP_ENV:"prod"},{H404_MOCK_FIXTURES:"1"},{H404_LIVE_SETTLEMENT:"1"},
    {H404_PRINT_MODE:"live"},{TEST_PG_IP:"203.0.113.1"},{H404_WECHAT_LOGIN_ENABLED:"1"},{TEST_ACCOUNTS:"[]"}])
    assert.throws(()=>phone.validate({...env,...bad}));
});
test("both TEST clients through private HTTP bridge and isolated PostgreSQL",async t=>{
  const {db,pool}=await isolated(t);
  Object.assign(process.env,env);
  await phone.provision(pool,rows,passwords);
  const persistence=require("../backend/db/pg_orders").createOrderPersistence({db});
  const inner=await require("../backend/mock/server").start(0,{phonePool:pool,persistence});
  const front=gateway({port:inner.address().port,rows,persistence,pool});
  front.listen(0,"127.0.0.1"); await once(front,"listening");
  t.after(()=>{front.close();inner.close()});
  async function rpc(data){
    const r=await fetch("http://127.0.0.1:"+front.address().port+"/private-test",
      {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});
    return r.json();
  }
  const get=path=>rpc({path:"/api/v1/"+path,method:"GET",authorization:"Bearer mock-customer-usr_customer_demo"});
  assert.equal((await get("orders")).statusCode,401);
  for(const p of ["mock/reset","webhooks/wechatpay","auth/workbench","orders/../mock/reset","admin/workbench/accounts"])
    assert.equal((await get(p)).statusCode,403);
  assert.equal((await rpc({method:"POST",path:"/api/v1/auth/wechat",invite:random(32)})).statusCode,403);
  const store=new Map();
  let id="qa_buyer", shared=0, direct=0;
  async function call(o) {
    assert.equal(o.path,"/private-test");assert.equal(o.header["X-WX-SERVICE"],"qa");
    if(o.config) {direct++;assert.equal(o.config.env,"env-test");} else shared++;
    return {statusCode:200,data:await rpc(o.data)};
  }
  const root=fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"h404-phone-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const buyerId="wx1111111111111111",staffId="wx2222222222222222";
  let appId=staffId;
  require("node:child_process").execFileSync(process.execPath,
    ["scripts/phone-pack.js",root+"/pack","env-test","qa",buyerId,staffId,buyerId]);
  const customer=root+"/pack/customer/", wb=root+"/pack/workbench/miniprogram/";
  assert.equal(fs.readdirSync(root+"/pack/container/backend/db/migrations").length,28);
  assert.ok(!fs.existsSync(root+"/pack/customer/backend"));
  const files=new Map();
  global.wx={env:{USER_DATA_PATH:"wxfile://usr"},getFileSystemManager:()=>({
    writeFileSync:(name,b64)=>files.set(name,b64),unlinkSync:name=>files.delete(name)}),
    showActionSheet:o=>o.success({tapIndex:0}),request(){assert.fail("local fallback")},login(){assert.fail("real login")},
    getAccountInfoSync:()=>({miniProgram:{envVersion:"trial",appId}}),
    showModal:o=>o.success({confirm:true,content:invites[id]}),
    setStorageSync:(k,v)=>store.set(k,v),getStorageSync:k=>store.get(k),removeStorageSync:k=>store.delete(k),
    cloud:{init(){},callContainer:call,Cloud:class{init(){} callContainer(o){return call(o)}}}};
  const auth=require(customer+"utils/auth"),vip=require(customer+"utils/vip"),staff=require(wb+"api/auth"),
    sessions=require(wb+"session/session"),merchant=require(wb+"api/merchant"),runner=require(wb+"api/runner");

  async function login(name){
    appId=staffId;id=name;
    const result=await staff.passwordLogin({username:id,password:passwords[id]});
    require(wb+"session/manager").establishPasswordSession(result.data);
    assert.ok(sessions.getSession());
  }
  await assert.rejects(staff.passwordLogin({username:"qa_shop",password:"123456"}));
  for(const [channel,skuId,shop,quantity] of [["hot_food","sku_hot_a_800","qa_shop",2],["convenience","shop-noodles::普通桶","qa_store",5]]){
    appId=buyerId;id="qa_buyer";
    const q=await vip.request("/checkout/quote",{channel,preview:true,addressId:vip.mock.addressId,items:[{skuId,quantity}]});
    assert.equal(auth.getSession().userId,"qa_buyer");
    const {orderId,status}=await vip.pay({},{quoteId:q.quoteId,agreed:true},q.totalFen);
    assert.equal(status,"succeeded");
    await login(shop);
    const row=(await merchant.getOrders()).data.items.find(r=>r.orderId===orderId);
    assert.ok(row);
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
    appId=staffId;
    const messages=await require(wb+"api/request").request({url:"/order-threads/"+threadId+"/messages?limit=10"});
    assert.deepEqual(messages.data.items.map(x=>x.text),["商品已备好","谢谢"]);
    await merchant.submitOrder(row.merchantOrderId,"ready","",random(16));
    const old=sessions.getSession().token;
    await staff.logout(old);
    assert.equal((await rpc({method:"GET",path:"/api/v1/merchant/orders",authorization:"Bearer "+old})).statusCode,401);
    await login("qa_runner");
    const task=(await runner.getAvailableTasks({channel})).data.items[0];
    await runner.claim([task.taskId]);
    await runner.act(task,"pickup",row.orderNo,row);
    await runner.act(task,"depart");
    const detail=(await require(wb+"api/request").request({url:"/deliveries/"+task.taskId})).data;
    const upload=await runner.uploadDeliveryProof(task.taskId,{contentType:"image/png",
      dataBase64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="});
    const photo=upload.data.proofPhotoUrl;
    await runner.act({...task,pickedStores:detail.items},"complete",photo);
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
    t.diagnostic(channel+" delivered, bidirectional messages, owner-only proof, account switch cleanup");
  }
  assert.ok(direct && shared);
  const count=direct+shared;
  wx.getAccountInfoSync=()=>({miniProgram:{envVersion:"release",appId}});
  await assert.rejects(vip.request("/orders"));
  appId=staffId;
  await assert.rejects(runner.getTrips());
  assert.equal(direct+shared,count);
});
