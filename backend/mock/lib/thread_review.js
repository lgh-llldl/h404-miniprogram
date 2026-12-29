"use strict";
const {fail}=require("./quote");
const {simulationOnly}=require("../../db/runtime");

// Internal test interface only. No provider URL, credentials, or assumed WeChat wire format.
// The caller authenticates participants and applies local text rules before this gate.
function createGate(options={}) {
  const {simulate, audit, timeoutMs=400, attempts=2, perMinute=120, parallel=4}=options;
  if(typeof simulate!=="function" || audit!==undefined&&typeof audit!=="function" ||
    Object.keys(options).some(k=>!["simulate","audit","timeoutMs","attempts","perMinute","parallel"].includes(k)) ||
    [[timeoutMs,10,1000],[attempts,1,2],[perMinute,1,600],[parallel,1,16]].some(([v,min,max])=>
      !Number.isSafeInteger(v)||v<min||v>max))throw Error("INVALID_THREAD_REVIEW_CONFIG");
  const recent=[];
  let active=0;
  const log=(outcome,attempt)=>{
    try{Promise.resolve(audit?.({event:"thread.review",outcome,attempt})).catch(()=>{});}catch{}
  };
  const unavailable=()=>fail("REVIEW_UNAVAILABLE","审核暂不可用",503);
  return async text=>{
    simulationOnly();
    if((process.env.H404_THREAD_REVIEW??"mock")!=="mock"||
      (process.env.H404_WECHAT_LOGIN_MODE??"mock")!=="mock")return unavailable();
    if(typeof text!=="string"||!text.trim()||[...text].length>200)return unavailable();
    for(let attempt=1;attempt<=attempts;attempt++){
      const now=performance.now();
      while(recent.length&&recent[0]<=now-60000)recent.shift();
      if(recent.length>=perMinute||active>=parallel){log("limited",attempt);return unavailable();}
      recent.push(now);
      active++;
      const controller=new AbortController();
      let timer;
      // A simulator ignoring cancellation still occupies its slot until it settles.
      const work=Promise.resolve().then(()=>simulate({text,signal:controller.signal}))
        .catch(()=>"error").finally(()=>{active--;});
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>{resolve("timeout");controller.abort();},timeoutMs);
      });
      const verdict=await Promise.race([work,timeout]);
      clearTimeout(timer);
      const result=["allow","reject","pending","limited","temporary","timeout"].includes(verdict)?verdict:"error";
      log(result,attempt);
      if(result==="allow")return true;
      if(result==="reject")fail("CONTENT_REJECTED","消息未通过审核",400);
      if(!["temporary","timeout"].includes(result)||attempt===attempts)return unavailable();
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    return unavailable();
  };
}
module.exports={createGate};
