"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const auth=require("../utils/auth"), api=require("../utils/messageApi");
const orders=require("../utils/orderApi");
const file="/api/v1/delivery-proofs/proof_abcdefgh";
const tick=()=>new Promise(r=>setImmediate(r));
let pending, previews, reads, stored;
function login(name) { auth.saveSession({token:name,userId:name}); }
function mount(t,name="messages") {
  pending=[]; previews=[]; reads=[];
  global.wx={getStorageSync:()=>stored,setStorageSync:(_,v)=>{stored=v;},removeStorageSync:()=>{stored=null;},
    getAccountInfoSync:()=>({miniProgram:{envVersion:"develop"}}),
    downloadFile:o=>pending.push(o),previewImage:o=>previews.push(o.current)};
  require("../utils/vip").mock.baseURL="http://127.0.0.1:18111/api/v1";
  login("A");
  let p;
  global.Page=def=>{p=def;};
  const mod=require.resolve("../pages/"+name+"/"+name);
  delete require.cache[mod];require(mod);
  p.setData=data=>Object.assign(p.data,data);
  api.fetchMessages=async()=>({unreadCount:2,items:["one","two"].map(messageId=>({
    messageId,isUnread:true,photoUrl:file+messageId,createdAt:Date.now()}))});
  api.markMessageRead=async id=>{reads.push(id);return {messageId:id,readAt:"ok",unreadCount:2-reads.length};};
  t.after(()=>p.onUnload?.());
  return p;
}
const finish=(i,statusCode=200)=>pending[i].success({statusCode,tempFilePath:"tmp"+i});
const preview=(p,url)=>p.previewPhoto({currentTarget:{dataset:{url}}});
test("B1 two downloads straddle a switch; never publish or mark read",async t=>{
  const p=mount(t), load=p.load();await tick();
  finish(0);await tick();login("B");finish(1);await load;
  assert.deepEqual(p.data.items,[]);assert.deepEqual(reads,[]);
});
test("B1 out of order, preview ownership and offline switch",async t=>{
  const p=mount(t), load=p.load();await tick();finish(1);finish(0);await load;
  preview(p,"tmp1");preview(p,"old");assert.deepEqual(previews,["tmp1"]);
  login("B");preview(p,"tmp1");assert.equal(previews.length,1);
  api.fetchMessages=async()=>{throw Error("offline");};await p.load();
  assert.deepEqual(p.data.items,[]);assert.ok(p.data.loadError);
});
test("B1 old completion cannot replace newer paths; unload invalidates",async t=>{
  const p=mount(t), a=p.load();await tick();const b=p.load();await tick();
  finish(3);finish(2);await b;finish(0);finish(1);await a;
  assert.equal(p.data.items[0].resolvedPhotoUrl,"tmp2");
  const c=p.load();await tick();p.onUnload();finish(4);finish(5);await c;
  assert.deepEqual(p.data.items,[]);assert.equal(reads.length,2);
});
test("B1 photo authentication failure drops entire batch",async t=>{
  const p=mount(t), a=p.load();await tick();finish(0);finish(1,401);await a;
  assert.deepEqual(p.data.items,[]);assert.deepEqual(reads,[]);
});
test("B1 switch during auto-read aborts subsequent writes even after A returns",async t=>{
  const p=mount(t);api.markMessageRead=async id=>{reads.push(id);login("B");login("A");};
  const a=p.load();await tick();finish(0);finish(1);await a;
  assert.equal(reads.length,1);assert.deepEqual(p.data.items,[]);
});
test("B1 detail forbids stale preview and stale completion",async t=>{
  const p=mount(t,"order-detail");p.orderId="order";
  orders.fetchOrderDetail=async()=>({status:"delivered",items:[],address:{},deliveryProofUrl:file});
  const a=p.load();await tick();finish(0);await a;p.previewProof();assert.equal(previews.length,1);
  login("B");p.previewProof();assert.equal(previews.length,1);assert.equal(p.data.order,null);
  const b=p.load();await tick();login("C");finish(1);await b;assert.equal(p.data.order,null);
});
test("B1 stale storage and offline refresh clear cached previews",async t=>{
  const p=mount(t), load=p.load();await tick();finish(0);finish(1);await load;
  stored={token:"B",userId:"B"};
  preview(p,"tmp1");assert.equal(previews.length,0);
  api.fetchMessages=async()=>{throw Error("offline");};
  await p.load();assert.deepEqual(p.data.items,[]);
});
test("B1 auto-read authorization failure clears already published paths",async t=>{
  const p=mount(t);
  api.markMessageRead=async()=>{throw Object.assign(Error("expired"),{statusCode:401});};
  const a=p.load();await tick();finish(0);finish(1);await a;
  assert.deepEqual(p.data.items,[]);preview(p,"tmp0");assert.equal(previews.length,0);
});

test("UX3 stale after-sale completion cannot clear another session's draft",async t=>{
  const p=mount(t,"order-detail"); p.orderId="order";
  orders.fetchOrderDetail=async()=>({status:"delivered",items:[],address:{}});
  let finishRequest;
  orders.submitAfterSales=()=>new Promise(resolve=>{finishRequest=resolve;});
  wx.showToast=()=>assert.fail("stale toast");
  await p.load();
  p.onIssue({detail:{value:"A private"}});
  await p.load();
  assert.equal(p.data.issueText,"A private");
  const request=p.reportMissing();
  login("B");
  assert.equal(p.data.issueText,"");
  assert.equal(p.data.submitting,false);
  assert.ok(!p._afterKey);
  await p.load();
  p.onIssue({detail:{value:"B draft"}});
  finishRequest(); await request;
  assert.equal(p.data.issueText,"B draft");
});
