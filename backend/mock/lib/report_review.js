"use strict";
const { createHash } = require("node:crypto");
const { enforceAdminSeparation } = require("../../db/admin_rbac");
const { fail } = require("./quote");
const hash = s => createHash("sha256").update(s).digest("hex");
const invalid = () => fail("VALIDATION_ERROR","举报处理参数无效",400);
const states = ["pending","reviewing","escalated","archived"];

async function review(store, a, r) {
  if (a.role !== "admin") fail("FORBIDDEN","无管理员权限",403);
  // Never inherit the legacy unrestricted fallback for an unassigned administrator.
  const demo = a.userId === "adm_demo" && a.fixture !== false &&
    process.env.H404_MOCK_FIXTURES !== "0" && !process.env.H404_WORKBENCH_ACCOUNTS;
  const env = {H404_ADMIN_RBAC_SEPARATION:"1", H404_ADMIN_SCOPE_MAP:process.env.H404_ADMIN_SCOPE_MAP};
  if (demo && env.H404_ADMIN_SCOPE_MAP === undefined && process.env.H404_ADMIN_RBAC_SEPARATION !== "1")
    env.H404_ADMIN_SCOPE_MAP = '{"adm_demo":["ops_admin"]}';
  enforceAdminSeparation({auth:a,actionKey:"management:exceptions",env});

  const cases = new Map();
  for (const row of await store.reviewRows(a.userId)) {
    const id = hash(row.ref + ":" + row.seq);
    if (row.action === "reports") cases.set(id,{...row,id,status:"pending"});
    else if (cases.has(id)) cases.get(id).status = row.action.slice(7);
  }
  if (!r.write) {
    const status = r.query.get("status") || "pending";
    if (!states.includes(status)) invalid();
    const rows = [...cases.values()].filter(x=>x.status===status)
      .map(x=>({id:x.id,channel:x.channel,status,reportedAt:new Date(x.created_at).toISOString()}))
      .sort((a,b)=>a.reportedAt.localeCompare(b.reportedAt)||a.id.localeCompare(b.id));
    const cursor = r.query.get("cursor");
    const start = cursor ? rows.findIndex(x=>x.id===cursor)+1 : 0;
    if (cursor && !start) fail("QUEUE_CHANGED","列表已更新，请刷新");
    const items=rows.slice(start,start+20);
    return {items,nextCursor:start+items.length<rows.length?items.at(-1).id:null};
  }
  const {body,key,reportId} = r;
  if (!key || key.length>128 || !body || Object.keys(body).length!==1 ||
      !states.slice(1).includes(body.status)) invalid();
  const row=cases.get(reportId);
  if (!row) fail("NOT_FOUND","举报不存在",404);
  const actor=JSON.stringify([a.role,a.userId,a.actorId]);
  const key_hash=hash(key), digest=hash(JSON.stringify(["review",reportId,body.status]));
  const prior=await store.prior(actor,key_hash);
  if (prior && prior.digest!==digest) fail("IDEMPOTENCY_CONFLICT","请勿重复使用请求键");
  if (!prior) {
    if (row.status!==(body.status==="reviewing"?"pending":"reviewing"))
      fail("QUEUE_CHANGED","已由其他操作处理，请刷新");
    await store.log({actor,key_hash,digest,action:"review:"+body.status,ref:row.ref,
      seq:row.seq,order_id:row.order_id,created_at:new Date().toISOString()});
  }
  return {id:reportId,status:body.status};
}
module.exports=review;
