"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const lan=require(path.resolve(process.env.LAN_PACKAGE,"lan.js"));
const random=n=>require("node:crypto").randomBytes(n).toString("hex");
test("LAN boundaries",()=>{
  for(const ip of ["0.0.0.0","127.0.0.1","8.8.8.8","172.32.0.1","::"])assert.equal(lan.privateIP(ip),false);
  assert.ok(lan.sameSubnet("172.20.10.7","255.255.255.240","172.20.10.8"));
  assert.ok(!lan.sameSubnet("172.20.10.7","255.255.255.240","172.20.10.20"));
  const front=new (require("node:events").EventEmitter)();
  let hits=0;front.on("request",()=>hits++);
  lan.secure(front,"192.168.1.8","255.255.255.0");
  for(const [remoteAddress,host] of [["203.0.113.9","192.168.1.8:18111"],["192.168.1.3","other"],["192.168.1.3","192.168.1.8:18111"]])
    front.emit("request",{socket:{remoteAddress},headers:{host}},{writeHead:code=>assert.equal(code,403),end(){}});
  assert.equal(hits,1);
});
test("fresh private PG and generated clients",async t=>{
 const run=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"lan-"));
 const buyerId="wx1111111111111111",staffId=buyerId,root=run+"/projects";
 lan.prepare(root,"192.168.1.8",buyerId,random(8));
 for(const folder of ["customer","dual","workbench/miniprogram"]){
   const base=root+"/"+folder+"/",app=require(base+"app.json");
   const pages=[...app.pages,...(app.subPackages||[]).flatMap(s=>s.pages.map(p=>s.root+"/"+p))];
   assert.equal(new Set(pages).size,pages.length);
   for(const p of pages)for(const ext of [".js",".wxml"])assert.ok(fs.existsSync(base+p+ext),p+ext);
   if(folder==="dual"){
     let gate,url;global.Page=p=>gate=p;global.wx={switchTab:o=>url=o.url,reLaunch:o=>url=o.url};
     require(base+"lan/start");gate.buy();assert.equal(url,"/pages/index/index");
     gate.work();assert.equal(url,"/staff/pages/entry/index");
     for(const role of ["merchant","runner","admin"])assert.ok(pages.includes(require(base+"staff/session/guard").routeForRole(role).slice(1)));
   }
   t.diagnostic(folder+" routes "+pages.length);
 }
 await lan.start(process.env.PG_BIN,null,run,async({front,invites,passwords,pgport})=>{
  assert.notEqual(pgport,5432);
  for(const dual of [true,false]){
    const customer=root+(dual?"/dual/":"/customer/"),wb=dual?customer+"staff/":root+"/workbench/miniprogram/";
    let appId=buyerId;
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
  let id="qa_buyer", direct=0;
  const files=new Map();
  global.wx={env:{USER_DATA_PATH:"wxfile://usr"},getFileSystemManager:()=>({
    writeFileSync:(name,b64)=>files.set(name,b64),unlinkSync:name=>files.delete(name)}),
    showActionSheet:o=>o.success({tapIndex:0}),request(o){
      assert.equal(o.url,"http://192.168.1.8:18111/private-test");
      assert.equal(o.method,"POST");direct++;
      rpc(o.data).then(data=>o.success({statusCode:200,data}),o.fail)
    },login(){assert.fail("real login")},
    getAccountInfoSync:()=>({miniProgram:{envVersion:"develop",appId}}),
    showModal:o=>o.success({confirm:true,content:invites[id]}),
    setStorageSync:(k,v)=>store.set(k,v),getStorageSync:k=>store.get(k),removeStorageSync:k=>store.delete(k),
    cloud:null};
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
    await login(shop);
    await merchant.updateAcceptMode({acceptMode:"manual"});
    appId=buyerId;id="qa_buyer";
    const q=await vip.request("/checkout/quote",{channel,preview:true,addressId:vip.mock.addressId,items:[{skuId,quantity}]});
    assert.equal(auth.getSession().userId,"qa_buyer");
    const {orderId,status}=await vip.pay({},{quoteId:q.quoteId,agreed:true},q.totalFen);
    assert.equal(status,"succeeded");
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
    t.diagnostic(channel+" manual acceptance, delivered, bidirectional messages, owner-only proof, account switch cleanup");
  }
  assert.ok(direct>10);
  const count=direct;
  wx.getAccountInfoSync=()=>({miniProgram:{envVersion:"release",appId}});
  await assert.rejects(vip.request("/orders"));
  appId=staffId;
  await assert.rejects(runner.getTrips());
  assert.equal(direct,count);
  }
 });
 fs.rmSync(run,{recursive:true,force:true});
});
