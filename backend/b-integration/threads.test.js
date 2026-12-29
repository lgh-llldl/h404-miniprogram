"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {start}=require("../mock/server");
for(const pg of [false,true]) test("order threads HTTP "+(pg?"PG":"memory"),async t=>{
  let origin,s,verdict="allow",checks=0;
  const env={};
  if(pg)s=await require("../db/tests/workbench_server").setup(t,"1",undefined,false,env);
  else{
    const server=await start(0,{threadReview:{simulate:args=>{
      assert.deepEqual(Object.keys(args).sort(),["signal","text"]);
      checks++;return verdict;
    }}});
    t.after(()=>server.close());
    origin="http://127.0.0.1:"+server.address().port+"/api/v1";
  }
  async function api(token,path,body,status=200,key=randomUUID()){
    const res=await fetch((pg?s.url():origin)+path,{method:body?"POST":"GET",redirect:"error",
      headers:{authorization:"Bearer "+token,"content-type":"application/json",...(key?{"Idempotency-Key":key}:{})},
      body:body?JSON.stringify(body):undefined});
    const j=await res.json();
    assert.equal(res.status,status,path+" "+j.code+" "+j.message);
    return j.data;
  }
  const buyer="mock-customer-usr_customer_demo",merchant="mock-merchant-mer_hot_a",other="mock-merchant-mer_hot_b";
  const admin="mock-admin-adm_demo",runner="mock-runner-run_demo_001",shop="mock-merchant-mer_conv";
  async function place(channel,skuId,staff){
    const b={channel,addressId:"addr_demo_001",items:[{skuId,quantity:2}]};
    const q=await api(buyer,"/checkout/quote",b);
    const key=randomUUID(), input={...b,quoteId:q.quoteId,agreed:true};
    const created=await api(buyer,"/orders",input,200,key);
    const {orderId,displayOrderNo,businessDate}=created;
    const replay=await api(buyer,"/orders",input,200,key);
    const {deliveryCode,...stable}=created;
    assert.deepEqual(replay,stable);
    assert.equal(displayOrderNo,channel==="hot_food"?"500":"000");
    assert.match(businessDate,/^\d{4}-\d{2}-\d{2}$/);
    const p=await api(buyer,"/orders/"+orderId+"/pay",{payChannel:"wechat_mock",mock:true});
    await api(buyer,"/mock/payments/"+p.paymentId+"/succeed",{});
    const mo=(await api(staff,"/merchant/orders")).items.find(m=>m.orderId===orderId);
    assert.equal(mo.displayOrderNo,displayOrderNo);
    assert.equal(mo.businessDate,businessDate);
    return {orderId,merchantOrderId:mo.merchantOrderId};
  }
  const a=await place("hot_food","sku_hot_a_800",merchant);
  const b=await place("convenience","sku_conv_test_750",shop);
  const base="/orders/"+a.orderId,first=base+"/order-threads",list="/order-threads";
  const text="餐品正在准备",body={text,merchantOrderId:a.merchantOrderId};
  await api("invalid",list,null,401);
  await api(other,first,body,404);
  await api(buyer,first,body,403);
  await api(shop,first,{text,merchantOrderId:b.merchantOrderId},404);
  await api(merchant,first,{...body,recipient:"any"},400);
  await api(merchant,first,body,400,null);
  if(!pg){
    assert.equal(checks,0);
    verdict="pending";
    await api(merchant,first,body,503);
    verdict="reject";
    await api(merchant,first,body,400);
    assert.deepEqual((await api(buyer,list)).items,[]);
    verdict="allow";
    checks=0;
  }
  const key=randomUUID();
  const results=await Promise.all(Array.from({length:4},()=>api(merchant,first,body,200,key)));
  if(!pg)assert.equal(checks,1);
  assert.equal(results[0].thread.displayOrderNo,"500");
  assert.equal(new Set(results.map(x=>x.message.messageId)).size,1);
  await api(merchant,first,{...body,text:"另一个请求"},409,key);
  const thread=list+"/"+results[0].threadId,msg=thread+"/messages";
  await api(other,msg,null,404);
  await api(admin,msg,null,404);
  await api(runner,msg,null,404);
  assert.equal((await api(buyer,list)).items[0].unreadCount,1);
  assert.equal((await api(buyer,thread+"/read",{throughSeq:1})).unreadCount,0);
  for(const bad of ["电话 138 0000 0000","https://example.invalid","加微信","a".repeat(201)])
    await api(buyer,msg,{text:bad},400);
  await api(buyer,msg,{text:"收到",photoUrl:"x"},400);
  const guarded={text:"收到",expectedSeq:1},requestKey=randomUUID();
  const sent=await api(buyer,msg,guarded,200,requestKey);
  assert.equal((await api(buyer,msg,guarded,200,requestKey)).message.messageId,sent.message.messageId);
  await api(buyer,msg,guarded,409);
  await api(merchant,first,{...body,expectedSeq:0},409);
  await api(buyer,msg,{text:"收到",expectedSeq:-1},400);
  assert.equal((await api(merchant,msg)).items.length,2);
  const conv=await api(shop,"/orders/"+b.orderId+"/order-threads",{text,merchantOrderId:b.merchantOrderId});
  assert.equal(conv.thread.channel,"convenience");
  assert.equal((await api(buyer,list)).items.length,2);
  const report=thread+"/reports";
  const reportKey=randomUUID();
  await api(other,report,{seq:1},404);
  await api(buyer,report,{seq:2},400);
  await api(buyer,report,{seq:1,text:"extra"},400);
  for(let i=0;i<2;i++)assert.equal((await api(buyer,report,{seq:1},200,reportKey)).received,true);
  if(pg)assert.equal((await s.db.one("SELECT count(*)::int AS n FROM order_thread_actions WHERE action='reports'")).n,1);
  const queue="/thread-reports";
  for(const user of [merchant,buyer,runner])await api(user,queue,null,403);
  const [ticket]=(await api(admin,queue)).items;
  assert.deepEqual(Object.keys(ticket).sort(),["channel","id","reportedAt","status"]);
  assert.equal(ticket.channel,"hot_food");
  const route=queue+"/"+ticket.id;
  await api(merchant,route,{status:"reviewing"},403);
  await api(admin,route,{status:"archived"},409);
  await api(admin,route,{status:"reviewing",text:"extra"},400);
  await api(admin,route,{status:"reviewing"},400,null);
  const k=randomUUID(),accept={status:"reviewing"};
  const results2=await Promise.all([api(admin,route,accept,200,k),api(admin,route,accept,200,k)]);
  assert.deepEqual(results2[0],results2[1]);
  await api(admin,route,accept,409);
  await api(admin,route,{status:"escalated"},409,k);
  await api(admin,route,{status:"escalated"});
  await api(admin,route,{status:"archived"},409);
  assert.equal((await api(admin,queue)).items.length,0);
  assert.equal((await api(admin,queue+"?status=escalated")).items[0].id,ticket.id);
  await api(admin,msg,null,404);
  await api(merchant,base+"/support-grant",{},403);
  const g=await api(admin,base+"/support-grant",{});
  const h=await api(admin,first,{...g,text:"客服为您核实订单"});
  await api(merchant,list+"/"+h.threadId+"/messages",null,404);
  await api(buyer,list+"/"+h.threadId+"/reports",{seq:1});
  assert.equal((await api(admin,queue)).items.length,0,"no self-review");
  await api(merchant,"/merchant/orders/"+a.merchantOrderId+"/ready",{});
  const task=(await api(runner,"/deliveries/available?channel=hot_food")).items.find(x=>x.orderId===a.orderId);
  const job={taskId:task.taskId,text:"正在配送"};
  await api(runner,first,job,404);
  await api(runner,"/deliveries/"+job.taskId+"/claim",{});
  const d=await api(runner,first,job);
  const dm=list+"/"+d.threadId+"/messages";
  await api("mock-runner-run_demo_002",dm,null,404);
  for(let i=0;i<5;i++)await api(merchant,msg,{text:"正在打包"});
  await api(merchant,msg,{text:"已打包"},429);
  if(pg){
    const second=async role=>{
      const user=randomUUID(),rid=randomUUID(),token="test."+randomUUID();
      const hash=require("node:crypto").createHash("sha256").update(token).digest("hex");
      await s.db.query("INSERT INTO users(id,status) VALUES($1,'active')",[user]);
      await s.db.query("INSERT INTO user_roles(id,user_id,role) VALUES($1,$2,$3)",[rid,user,role]);
      await s.db.query("INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at) VALUES($1,$2,'mock','mock',false,now()+interval '1 hour')",[hash,rid]);
      return {token,hash};
    };
    const stranger=await second("customer"),staff=await second("admin");
    for(const token of [stranger.token,staff.token]){
      assert.deepEqual((await api(token,list)).items,[]);
      await api(token,msg,null,404);
      await api(token,msg,{text:"收到"},404);
      await api(token,thread+"/read",{throughSeq:1},404);
      await api(token,list+"/"+h.threadId+"/messages",null,404);
    }
    await api(staff.token,base+"/support-grant",{},403);
    await api(staff.token,queue,null,403);
    const audit=await s.db.many("SELECT action,actor FROM order_thread_actions WHERE action LIKE 'review:%' ORDER BY created_at");
    assert.deepEqual(audit.map(x=>x.action),["review:reviewing","review:escalated"]);
    assert.ok(audit.every(x=>JSON.parse(x.actor)[1]==="adm_demo"));
    env.H404_ADMIN_RBAC_SEPARATION="1";
    env.H404_ADMIN_SCOPE_MAP=JSON.stringify({adm_demo:["finance_approver","admin_read"]});
    await s.restart();
    await api(admin,queue,null,403);
    await api(admin,route,{status:"archived"},403);
    env.H404_ADMIN_SCOPE_MAP=JSON.stringify({adm_demo:["ops_admin"]});
    await s.db.query("UPDATE sessions SET revoked_at=now() WHERE token_hash=$1",[stranger.hash]);
    await api(stranger.token,list,null,401);
    await s.restart();
    assert.equal((await api(admin,queue+"?status=escalated")).items[0].id,ticket.id);
    assert.equal((await api(buyer,msg)).items.length,7);
    await s.db.query("UPDATE order_support_grants SET revoked_at=now()");
    await api(admin,list+"/"+h.threadId+"/messages",null,404);
    await api(buyer,list+"/"+h.threadId+"/messages",{text:"收到"},409);
    await s.db.query("UPDATE delivery_tasks SET runner_id='run_demo_002',claimed_at=clock_timestamp() WHERE id=$1",[job.taskId]);
    await api(runner,dm,null,404);
    await api("mock-runner-run_demo_002",dm,null,404);
    await s.db.query("UPDATE delivery_tasks SET runner_id='run_demo_001',claimed_at=clock_timestamp() WHERE id=$1",[job.taskId]);
    await api(runner,dm,null,404);
    await api(buyer,dm,{text:"收到"},409);
    env.H404_THREAD_REVIEW="offline";
    await s.restart();
    await api(buyer,msg,{text:"收到"},503);
  }
});
