"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("../db/tests/workbench_server");
const buyer = "mock-customer-usr_customer_demo", shop = "mock-merchant-mer_hot_a";
const manual = (api, actor) => api(actor, "/merchant/settings/accept-mode", {acceptMode:"manual"}, 200, "PATCH");
async function paid(api, skus) {
  const q = await api(buyer, "/checkout/quote", {channel:"hot_food",addressId:"addr_demo_001",
    items:skus.map(skuId=>({skuId,quantity:1}))});
  const create = () => api(buyer,"/orders",{quoteId:q.quoteId,agreed:true},200,"POST","same-order");
  const results = await Promise.all([create(), create()]);
  const {orderId} = results[0];
  assert.equal(results[1].orderId, orderId);
  const p = await api(buyer,"/orders/"+orderId+"/pay",{payChannel:"wechat_mock",mock:true});
  await api(buyer,"/mock/payments/"+p.paymentId+"/succeed",{});
  return orderId;
}
test("paid order persists and committed refund replays after restart with one PG slot", async t=>{
  const {api,restart,db} = await setup(t,"1",undefined,false,{PG_POOL_MAX:"1",PG_CONNECT_TIMEOUT_MS:"1200"});
  await manual(api,shop);
  await manual(api,"mock-merchant-mer_hot_b");
  const id = await paid(api,["sku_hot_a_800","sku_hot_b_800"]);
  const path = "/orders/"+id;
  await restart();
  assert.equal((await api(buyer,path)).paymentStatus,"paid");
  const retry = () => api(buyer,path+"/refund",{reason:"模拟取消"},200,"POST","same-refund");
  const first = await retry();
  assert.equal(first.status,"succeeded");
  assert.equal(first.amountFen,1700);
  await restart();
  assert.deepEqual(await retry(),first);
  assert.equal((await api(buyer,path)).paymentStatus,"refunded");
  assert.equal((await db.one("SELECT count(*)::int n FROM refunds WHERE order_id=$1",[id])).n,1);
});

for (const decision of ["approve","reject"]) test("refund replay after restart and "+decision, async t=>{
  const {api,restart,db} = await setup(t);
  const id = await paid(api,["sku_hot_a_800","sku_hot_b_800"]);
  const path="/orders/"+id;
  const retry=()=>api(buyer,path+"/refund",{reason:"模拟售后"},200,"POST","lost-refund-response");
  const first=await retry();
  assert.equal(first.status,"pending_review");
  const decide=()=>api("mock-admin-adm_demo","/admin/refunds/"+first.refundId+"/"+decision,
    {reason:"模拟审核"},200,"POST","lost-review-response");
  await Promise.all([decide(),decide()]);
  await restart();
  assert.equal((await api(buyer,path)).paymentStatus,decision==="approve"?"refunded":"paid");
  const replay=await retry();
  assert.equal(replay.refundId,first.refundId);
  assert.equal(replay.amountFen,1700);
  assert.equal(replay.status,decision==="approve"?"succeeded":"rejected");
  assert.equal(replay.review,false);
  assert.equal((await db.one("SELECT count(*)::int n FROM refunds WHERE order_id=$1",[id])).n,1);
});

test("concurrent split-order refusal and acceptance survive retry without dispatch or payout", async t=>{
  const {api,restart,db}=await setup(t);
  const other="mock-merchant-mer_hot_b";
  await Promise.all([manual(api,shop),manual(api,other)]);
  const id=await paid(api,["sku_hot_a_800","sku_hot_b_800"]);
  const sub=async actor=>(await api(actor,"/merchant/orders")).items.find(x=>x.orderId===id).merchantOrderId;
  const accept="/merchant/orders/"+await sub(shop)+"/accept";
  const reject="/merchant/orders/"+await sub(other)+"/reject";
  await api(shop,reject,{reason:"缺货"},403);
  const act=()=>Promise.all([api(shop,accept,{},200,"POST","retry-accept"),
    api(other,reject,{reason:"缺货"},200,"POST","retry-reject")]);
  const [first,again]=await Promise.all([act(),act()]);
  assert.deepEqual(again,first);
  await restart();
  assert.deepEqual(await act(),first);
  assert.deepEqual((await db.many("SELECT kitchen_status FROM merchant_orders WHERE order_id=$1 ORDER BY kitchen_status",[id])).map(r=>r.kitchen_status),["accepted","rejected"]);
  // This schema holds exactly one order. The journal uses business_ref_id, not order_id.
  assert.equal((await db.one("SELECT count(*)::int n FROM settlement_entries WHERE entry_type='runner_payable'")).n,0);
  for(const table of ["delivery_tasks","refunds"])
    assert.equal((await db.one("SELECT count(*)::int n FROM "+table+" WHERE order_id=$1",[id])).n,0);
});
