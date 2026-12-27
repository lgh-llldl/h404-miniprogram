"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {request,receipt,simulation}=require("../provider-simulation");
const {buildPayload,createAdapters}=require("../adapters");
const job={recipientRef:"merchant:one",purpose:"notice",orderId:"one",summary:"有新订单",idempotencyKey:"event"};
const binding={recipientRef:job.recipientRef,member:"test_one",merchantId:"one",consent:true,
  tickets:new Map([["batch",{merchantId:"one",orderId:"one",text:"测试商品 ×1"}]])};
test("E06 ticket binding, injection and voice gate",()=>{
  const p=buildPayload({...job,adapter:"cloud_print",merchantId:"one",batchId:"batch"});
  assert.equal(request(p,binding,1).api,"Open_printMsg");
  assert.throws(()=>request(p,{...binding,voice:true},1));
  assert.throws(()=>request({...p,orderRef:"two"},binding,1));
  assert.throws(()=>request(p,{...binding,tickets:new Map([["batch",{merchantId:"one",orderId:"one",text:"<CUT>"}]])},1));
  assert.equal(receipt(p.adapter,{ret:0,data:"mock_id"}).result,"accepted");
});
test("E07 voice requires consent and an unambiguous receipt",()=>{
  const p=buildPayload({...job,adapter:"phone"});
  assert.throws(()=>request(p,{...binding,consent:false},1,2));
  assert.equal(request(p,binding,1,2).body.sig.length,64);
  assert.equal(receipt("phone",{result:0}).result,"unknown");
});
test("E07 WeCom simulated C04 acceptance, dedupe and invalid recipient",async()=>{
  const a=createAdapters({transport:simulation(new Map([[job.recipientRef,binding]]),
    new Map([["event",{errcode:0,msgid:"mock_one"}]]))});
  const p={...job,adapter:"wecom"};
  assert.equal((await a.send(p)).result,"accepted");
  assert.equal((await a.send(p)).deduplicated,true);
  assert.equal(receipt("wecom",{errcode:0,msgid:"mock_one",invaliduser:"test_one"}).result,"unknown");
});
