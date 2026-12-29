"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createGate}=require("../mock/lib/thread_review");
const unavailable={code:"REVIEW_UNAVAILABLE",status:503};

test("review boundary: explicit approval only, sanitized logs, config rejection",async()=>{
  for(const bad of [{},{timeoutMs:0},{attempts:3},{parallel:0},{perMinute:NaN},{url:"invalid"}])
    assert.throws(()=>createGate({simulate:()=>"allow",...bad,...(!Object.keys(bad).length?{simulate:null}:{})}),/INVALID_THREAD_REVIEW_CONFIG/);
  const events=[];
  const text="敏感测试数据";
  for(const value of [undefined,null,{},true,"pending","limited",text,"reject"]){
    const gate=createGate({simulate:()=>value,audit:e=>events.push(e)});
    await assert.rejects(gate(text),value==="reject"?{code:"CONTENT_REJECTED",status:400}:unavailable);
  }
  await assert.rejects(createGate({simulate:()=>{throw Error(text)},audit:e=>events.push(e)})(text),unavailable);
  assert.equal(events.length,9);
  assert.ok(!JSON.stringify(events).includes(text));
  assert.ok(events.every(e=>Object.keys(e).sort().join(",")==="attempt,event,outcome"));
});

test("review timeout aborts, bounded retry, throttling and concurrency",async()=>{
  let calls=0;
  const gate=createGate({timeoutMs:15,perMinute:2,simulate:({signal})=>{
    if(++calls===1)return new Promise(resolve=>signal.addEventListener("abort",()=>resolve("allow")));
    return "allow";
  }});
  assert.equal(await gate("测试"),true);
  assert.equal(calls,2);
  await assert.rejects(gate("测试"),unavailable);
  let retries=0;
  await assert.rejects(createGate({simulate:()=>{retries++;return "temporary";}})("测试"),unavailable);
  assert.equal(retries,2);
  const stuck=createGate({timeoutMs:10,attempts:1,parallel:1,simulate:()=>new Promise(()=>{})});
  const first=stuck("测试");
  await assert.rejects(stuck("测试"),unavailable);
  await assert.rejects(first,unavailable);
});

test("simulation cannot activate production, disabled review or unverified live mode",async()=>{
  const previous={...process.env};
  let calls=0;
  try{
    const gate=createGate({simulate:()=>{calls++;return "allow";}});
    process.env.H404_THREAD_REVIEW="wechat";
    await assert.rejects(gate("测试"),unavailable);
    process.env.H404_THREAD_REVIEW="mock";
    process.env.APP_ENV="production";
    await assert.rejects(gate("测试"),/PROD_LOCKED/);
    assert.equal(calls,0);
  }finally{
    for(const name of ["APP_ENV","H404_THREAD_REVIEW"]){
      if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];
    }
  }
});
