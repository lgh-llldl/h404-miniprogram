"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {fail}=require("./quote");
const hash=s=>createHash("sha256").update(s).digest("hex");
const missing=()=>fail("NOT_FOUND","会话不存在",404);
const invalid=()=>fail("VALIDATION_ERROR","请求无效",400);
const closed=()=>fail("THREAD_READ_ONLY","当前会话不可发送",409);
const id=s=>typeof s==="string" && /^[\w-]{1,128}$/.test(s);
const fields={merchant:"merchantOrderId",runner:"taskId",support:"supportGrantId"};
const labels={merchant:"订单商家",runner:"本单跑腿",support:"官方客服"};
const kindOf=a=>a.role==="admin"?"support":a.role;
function route(method,path) {
  if(method==="GET"&&path==="/api/v1/thread-reports")return {action:"review"};
  const reviewId=/^\/api\/v1\/thread-reports\/([0-9a-f]{64})$/.exec(path);
  if(method==="POST"&&reviewId)return {action:"review",reportId:reviewId[1],write:true};
  const m=/^\/api\/v1\/(?:order-threads(?:\/([\w-]+)\/(messages|read|reports))?|orders\/([\w-]+)\/(order-threads|support-grant))$/.exec(path);
  if(!m)return;
  const action=m[4]||m[2]||"list";
  if(method==="GET" && (action==="list"||action==="messages"))return {action,tid:m[1]};
  if(method==="POST" && action!=="list")return {action:action==="messages"?"send":action,tid:m[1],oid:m[3],write:true};
}
function validateText(raw) {
  if(typeof raw!=="string")invalid();
  const text=raw.normalize("NFKC").trim();
  if(!text || [...text].length>200)invalid();
  if(process.env.H404_THREAD_REVIEW && process.env.H404_THREAD_REVIEW!=="mock")
    fail("REVIEW_UNAVAILABLE","审核暂不可用",503);
  const compact=text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu,"");
  if(!/^[\p{Script=Han}a-zA-Z0-9 ，。！？、,.!?（）()：:]+$/u.test(text) ||
    /(?:[a-z0-9]\s*[.。]\s*[a-z0-9])|[:：]{2}/i.test(text) ||
    /[0-9零〇一二三四五六七八九十幺壹贰叁肆伍陆柒捌玖]{5}|http|www|微信|微[信芯]|加[我微v]|vx|wx|qq|电话|手机|联系|扫码|二维码|引流|广告|推广|返现|兼职|刷单|转账|私聊|公众号|支付宝|赌博|色情|辱骂|傻逼|去死|[a-z]{5}/i.test(compact))
    fail("CONTENT_REJECTED","仅限订单相关文字，请勿发送联系方式或链接",400);
  return text;
}
function allowedSupport(a) {
  if (a.role !== "admin") return false;
  const allow = process.env.H404_THREAD_SUPPORT_USERS;
  if (allow !== undefined) return allow.split(",").includes(a.userId);
  return a.userId==="adm_demo" && a.fixture!==false && process.env.H404_MOCK_FIXTURES!=="0";
}
function active(o) {
  return o.paymentStatus==="paid" && ["paid","preparing","ready","delivering"].includes(o.fulfillmentStatus);
}
function visible(t,o,a) {
  if(!o || t.customer_id!==o.customerId)return false;
  if(a.role==="customer")return o.customerId===a.userId;
  if(t.kind!==kindOf(a)||t.staff_id!==a.userId)return false;
  if(t.kind==="support")return allowedSupport(a)&&o.grants.some(g=>g.id===t.scope_id&&g.staff_id===a.userId);
  if(t.kind==="merchant")return o.stores.some(m=>m.merchantOrderId===t.scope_id&&m.merchantId===a.merchantId);
  return o.tasks.some(d=>d.taskId===t.scope_id&&d.runnerId===a.runnerId&&d.epoch===t.epoch&&d.status!=="cancelled");
}
function reason(t,o,customer) {
  if(!active(o) || t.kind==="runner"&&!o.tasks.some(d=>d.taskId===t.scope_id&&d.epoch===t.epoch&&
      ["assigned","picked_up","delivering"].includes(d.status)) ||
     t.kind==="merchant"&&!o.stores.some(m=>m.merchantOrderId===t.scope_id&&!["cancelled","completed","rejected"].includes(m.kitchenStatus)) ||
     t.kind==="support"&&!o.grants.some(g=>g.id===t.scope_id))return "ORDER_CLOSED";
  if((t.total??t.messages.length)>=60 || customer&&(t.replies??t.messages.filter(m=>m.side==="customer").length)>=10)return "REPLY_LIMIT";
  return null;
}
function view(t,o,customer) {
  const last=t.last_message??t.messages.at(-1),readOnlyReason=reason(t,o,customer);
  return {threadId:t.id,orderId:t.order_id,orderNo:o.orderNo,...require("./display").fields(o),channel:o.channel,peerRole:t.kind,
    peerLabel:customer?labels[t.kind]:"顾客",lastText:last.text,updatedAt:last.createdAt,
    unreadCount:t.unread??t.messages.filter(m=>m.seq>(customer?t.customer_read:t.staff_read)&&
      (m.side==="customer")!==customer).length,canReply:!readOnlyReason,readOnlyReason};
}
function page(items,after,key,size=20) {
  const at=after==null?-1:items.findIndex(x=>String(x[key])===after);
  if(after!=null&&at<0)invalid();
  const rows=items.slice(at+1,at+1+size);
  return {items:rows,nextCursor:items.length>at+1+size?String(rows.at(-1)[key]):null};
}
async function handle(store,a,r) {
  if(r.action==="review")return require("./report_review")(store,a,r);
  const {action,body,tid,write,query}=r;
  const customer=a.role==="customer",kind=kindOf(a);
  const actor=JSON.stringify([a.role,a.userId,a.actorId]);
  const message=m=>({...m,mine:(m.side==="customer")===customer});
  if(action==="list") {
    const rows=[], counts={support:0,runner:0,hot_food:0,convenience:0};
    const orderId=query.get("orderId"),scope=query.get("scope");
    if(orderId!==null&&!id(orderId)||scope!==null&&!id(scope))invalid();
    for(const t of await store.list(a)){
      if(orderId!==null&&t.order_id!==orderId||scope!==null&&t.scope_id!==scope)continue;
      const o=t.context||await store.order(t.order_id,false);
      if(!visible(t,o,a))continue;
      const item=view(t,o,customer);
      counts[t.kind==="merchant"?o.channel:t.kind]+=item.unreadCount;
      rows.push(item);
    }
    rows.sort((x,y)=>y.updatedAt.localeCompare(x.updatedAt)||y.threadId.localeCompare(x.threadId));
    const cursor=query.get("cursor"), size=Math.min(100,Math.max(20,parseInt(query.get("limit"),10)||20));
    // A moving thread must not shift the boundary of the next page.
    if(query.get("stable")==="1"){
      const [when,ref]=cursor?cursor.split("~"):[];
      if(cursor&&(!id(ref)||!Number.isFinite(Date.parse(when))))invalid();
      const rest=cursor?rows.filter(x=>x.updatedAt<when||x.updatedAt===when&&x.threadId.localeCompare(ref)<0):rows;
      const items=rest.slice(0,size),last=items.at(-1);
      return {items,counts,nextCursor:rest.length>size?last.updatedAt+"~"+last.threadId:null};
    }
    return {...page(rows,cursor,"threadId",size),counts};
  }
  let t=tid?await store.thread(tid):null;
  if(tid&&!t)missing();
  const oid=t?t.order_id:r.oid;
  const o=await store.order(oid,write);
  if(!o)missing();
  if(tid){
    if(write)t=await store.thread(tid);
    if(!t||!visible(t,o,a))missing();
  }
  if(!write){
    const p=page(t.messages.slice().reverse(),query.get("before"),"seq",query.get("limit")==="60"?60:20);
    return {...p,thread:view(t,o,customer),items:p.items.reverse().map(message)};
  }
  if(!body||typeof body!=="object"||Array.isArray(body)||!r.key||r.key.length>128)invalid();
  const grant=action==="support-grant",read=action==="read",first=action==="order-threads";
  if(grant&&!allowedSupport(a)||first&&customer)fail("FORBIDDEN","无权限",403);
  const report=action==="reports";
  const keys=grant?[]:report?["seq"]:read?["throughSeq"]:first?["text",fields[kind]]:["text"];
  const guarded=(first||action==="send")&&Object.hasOwn(body,"expectedSeq");
  if(guarded){
    if(!Number.isSafeInteger(body.expectedSeq)||body.expectedSeq<0||body.expectedSeq>60)invalid();
    keys.push("expectedSeq");
  }
  if(Object.keys(body).length!==keys.length||keys.some(k=>!Object.hasOwn(body,k)))invalid();
  let scope,epoch="";
  if(first){
    scope=body[fields[kind]];
    if(!id(scope))invalid();
    const d=o.tasks.find(d=>d.taskId===scope);
    if(kind==="runner")epoch=d?.epoch;
    const base={order_id:oid,customer_id:o.customerId,staff_id:a.userId,kind,scope_id:scope,epoch};
    if(!visible(base,o,a))missing();
    t=await store.find(base)||{...base,id:randomUUID(),messages:[],customer_read:0,staff_read:0};
  }
  const key=hash(r.key),digest=hash(JSON.stringify([action,oid,tid,keys.map(k=>body[k])]));
  const prior=await store.prior(actor,key);
  if(prior&&prior.digest!==digest)fail("IDEMPOTENCY_CONFLICT","请勿重复使用请求键",409);
  const record={actor,key_hash:key,digest,order_id:oid,action,created_at:new Date().toISOString()};
  if(grant){
    if(!active(o))closed();
    let g=o.grants.find(g=>g.staff_id===a.userId);
    if(prior&&prior.ref!==g?.id)missing();
    if(!g){
      g={id:randomUUID(),order_id:oid,staff_id:a.userId,expires_at:new Date(Date.now()+3600000).toISOString()};
      await store.grant(g);
    }
    if(!prior)await store.log({...record,ref:g.id});
    return {supportGrantId:g.id};
  }
  if(prior&&prior.ref!==t.id)missing();
  if(report){
    const seq=body.seq;
    if(!Number.isSafeInteger(seq)||seq<1||seq>t.messages.length||message(t.messages[seq-1]).mine)invalid();
    // Reference the immutable message without copying its text into operational logs.
    if(!prior&&!await store.reported(actor,t.id,seq))await store.log({...record,ref:t.id,seq});
    return {threadId:t.id,seq,received:true};
  }
  if(read){
    const n=body.throughSeq;
    if(!Number.isSafeInteger(n)||n<1||n>t.messages.length)invalid();
    const k=customer?"customer_read":"staff_read";
    if(!prior){
      t[k]=Math.max(t[k],n);
      await store.save(t);
      await store.log({...record,ref:t.id,seq:n});
    }
    return {threadId:t.id,throughSeq:t[k],unreadCount:view(t,o,customer).unreadCount};
  }
  let m;
  if(prior)m=t.messages[prior.seq-1];
  else {
    if(reason(t,o,customer))closed();
    // The parent lock serializes a late first attempt with a fresh process/key.
    if(guarded&&body.expectedSeq!==t.messages.length)fail("THREAD_CHANGED","会话已更新，请重新核对",409);
    const text=validateText(body.text);
    if(await store.limited(actor,oid))fail("RATE_LIMITED","请稍后再试",429);
    if(!r.reviewGate||await r.reviewGate(text)!==true)fail("REVIEW_UNAVAILABLE","审核暂不可用",503);
    m={messageId:randomUUID(),threadId:t.id,seq:t.messages.length+1,side:kind,text,createdAt:record.created_at};
    t.messages.push(m);
    await store.save(t);
    await store.log({...record,ref:t.id,seq:m.seq});
  }
  return {threadId:t.id,thread:view(t,o,customer),message:message(m)};
}
module.exports={route,handle};

// Serialize the in-memory fixture through its own queue. No HTTP credentials persisted.
module.exports.memory=function(state,a,r){
  const s=state.threadStore??={rows:new Map(),actions:new Map(),grants:[],queue:Promise.resolve()};
  const run=s.queue.then(()=>handle({
    reviewRows:user=>[...s.actions.values()].filter(x=>{
      const t=s.rows.get(x.ref);
      return (x.action==="reports"||x.action.startsWith("review:"))&&t&&t.staff_id!==user&&t.customer_id!==user;
    }).map(x=>({...x,channel:state.orders.get(x.order_id)?.channel})),
    list:()=>[...s.rows.values()],
    thread:id=>s.rows.get(id),
    order(id){
      const o=state.orders.get(id);
      if(!o)return;
      return {...o,stores:[...state.merchantOrders.values()].filter(m=>m.orderId===id),
        tasks:[...state.tasks.values()].filter(d=>d.orderId===id).map(d=>({...d,epoch:d.claimedAt})),
        grants:s.grants.filter(g=>g.order_id===id&&Date.parse(g.expires_at)>Date.now()&&!g.revoked_at)};
    },
    find:b=>[...s.rows.values()].find(t=>Object.keys(b).every(k=>b[k]===t[k])),
    prior:(actor,key)=>s.actions.get(actor+key),
    reported:(actor,ref,seq)=>[...s.actions.values()].some(x=>x.actor===actor&&x.action==="reports"&&x.ref===ref&&x.seq===seq),
    limited(actor,oid){
      const rows=[...s.actions.values()].filter(x=>x.actor===actor&&["send","order-threads"].includes(x.action)&&Date.parse(x.created_at)>Date.now()-60000);
      return rows.length>=20||rows.filter(x=>x.order_id===oid).length>=6;
    },
    grant:g=>s.grants.push(g),save:t=>s.rows.set(t.id,t),log:x=>s.actions.set(x.actor+x.key_hash,x)
  },a,r));
  s.queue=run.catch(()=>{});
  return run;
};
