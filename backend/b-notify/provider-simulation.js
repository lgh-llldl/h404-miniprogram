"use strict";
// Offline contract fixtures only. Bind logical recipients locally. No HTTP client.
const { createHash } = require("node:crypto");
const { simulationGate, PHONE_SCRIPT } = require("./adapters");
const { check } = require("./facts");
const hash = (algo, text) => createHash(algo).update(text).digest("hex");
function request(p, binding, time, random) {
  simulationGate();
  check(binding && binding.recipientRef === p.recipientRef && Number.isSafeInteger(time), "BAD_BINDING");
  if (p.adapter === "cloud_print") {
    check(binding.merchantId === p.merchantId && p.deviceBinding === "merchant:"+binding.merchantId, "DEVICE_NOT_BOUND");
    check(!binding.voice, "VOICE_COMMAND_NOT_VERIFIED");
    const ticket = binding.tickets?.get(p.batchId);
    check(ticket?.merchantId === p.merchantId && ticket.orderId === p.orderRef &&
      typeof ticket.text === "string" && ticket.text.trim() && !/[<>\r\0]|1\d{10}/.test(ticket.text), "BAD_TICKET");
    const content = ticket.text.replaceAll("\n","<BR>")+"<BR>";
    check(Buffer.byteLength(content)<=4000, "TICKET_TOO_LONG");
    return {api:"Open_printMsg", user:"offline", stime:time,
      sig:hash("sha1","offline"+"TEST_ONLY"+time), sn:"000000000",content,times:1};
  }
  if (p.adapter === "wecom") {
    check(/^test_[a-z0-9_]+$/.test(binding.member) && !/[<>]/.test(p.description), "BAD_MEMBER");
    return {touser:binding.member,agentid:1,msgtype:"textcard",enable_duplicate_check:1,
      textcard:{title:p.title,description:p.description,url:"https://workbench.invalid"+p.workbenchPath}};
  }
  check(p.adapter==="phone" && p.script===PHONE_SCRIPT && binding.consent===true &&
    Number.isSafeInteger(random) && random>0,"VOICE_NOT_AUTHORIZED");
  const mobile="00000000000";
  return {sdkappid:0,random,body:{tpl_id:1,params:[],playtimes:1,time,tel:{mobile,nationcode:"86"},
    sig:hash("sha256",`appkey=TEST_ONLY&random=${random}&time=${time}&mobile=${mobile}`),ext:""}};
}
function receipt(adapter,r) {
  const ref = adapter==="cloud_print" ? r?.ret===0 && r.data :
    adapter==="wecom" ? r?.errcode===0 && !r.invaliduser && !r.unlicenseduser && r.msgid :
    adapter==="phone" && r?.result===0 && r.callid;
  return typeof ref==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(ref)
    ? {result:"accepted",providerRequestId:ref} : {result:"unknown"};
}
function simulation(bindings, replies) {
  return {
    async send(p) {
      request(p,bindings.get(p.recipientRef),Math.floor(Date.now()/1000),123456);
      return receipt(p.adapter,replies.get(p.idempotencyKey));
    },
    async query() { return {result:"unknown"}; }
  };
}
module.exports={request,receipt,simulation};
