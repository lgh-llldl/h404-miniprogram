"use strict";
const {handle}=require("../mock/lib/threads");
module.exports=(db,a,r,token)=>db.withTransaction(async tx=>{
  if(r.write)await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,11))",[a.userId]);
  if(r.reportId)await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,12))",[r.reportId]);
  a=await require("./pg_auth").lockMerchantActor(tx,a,token);
  return handle({
    reviewRows:user=>tx.many(`SELECT x.action,x.ref,x.seq,x.created_at,x.order_id,o.channel
      FROM order_thread_actions x JOIN order_threads t ON x.ref=t.id AND t.order_id=x.order_id
      JOIN orders o ON o.id=x.order_id
      WHERE (x.action='reports' OR x.action LIKE 'review:%') AND t.staff_id<>$1 AND t.customer_id<>$1
      ORDER BY CASE x.action WHEN 'reports' THEN 0 WHEN 'review:reviewing' THEN 1 ELSE 2 END`,[user]),
    // One consistent statement for a foreground refresh, no per-thread lock cascade.
    list:()=>tx.many(`SELECT t.id,t.order_id,t.kind,t.staff_id,t.customer_id,t.epoch,t.scope_id,
      jsonb_array_length(t.messages) AS total,t.messages->-1 AS last_message,
      stats.replies,stats.unread,jsonb_build_object(
      'orderNo',o.order_no,'businessDate',o.business_date,'displayOrderNo',o.display_order_no,
      'customerId',o.customer_id,'channel',o.channel,'paymentStatus',o.payment_status,
      'fulfillmentStatus',o.fulfillment_status,
      'stores',jsonb_build_array(jsonb_build_object('merchantOrderId',m.id,'merchantId',m.merchant_id,'kitchenStatus',m.kitchen_status)),
      'tasks',jsonb_build_array(jsonb_build_object('taskId',d.id,'runnerId',d.runner_id,'status',d.status,'epoch',d.messaging_epoch::text)),
      'grants',jsonb_build_array(jsonb_build_object('id',g.id,'staff_id',g.staff_id))) AS context
      FROM order_threads t JOIN orders o ON o.id=t.order_id
      LEFT JOIN merchant_orders m ON m.order_id=o.id AND m.id=t.scope_id AND t.kind='merchant'
      LEFT JOIN delivery_tasks d ON d.order_id=o.id AND d.id=t.scope_id AND t.kind='runner'
      LEFT JOIN order_support_grants g ON g.order_id=o.id AND g.id=t.scope_id AND t.kind='support'
        AND g.revoked_at IS NULL AND g.expires_at>statement_timestamp()
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE msg->>'side'='customer')::int AS replies,
               count(*) FILTER (WHERE CASE WHEN $3::boolean THEN
                 idx>t.customer_read AND msg->>'side'<>'customer'
                 ELSE idx>t.staff_read AND msg->>'side'='customer' END)::int AS unread
        FROM jsonb_array_elements(t.messages) WITH ORDINALITY AS m(msg,idx)
      ) stats
      WHERE ${a.role==="customer"?"t.customer_id":"t.staff_id"}=$1
        AND ($2::text IS NULL OR t.order_id=$2)`,[a.userId,r.query.get("orderId"),a.role==="customer"]),
    reported:(actor,ref,seq)=>tx.one("SELECT 1 FROM order_thread_actions WHERE actor=$1 AND ref=$2 AND seq=$3 AND action='reports' LIMIT 1",[actor,ref,seq]),
    thread:id=>tx.one("SELECT * FROM order_threads WHERE id=$1",[id]),
    async order(id,write){
      const lock=write?" FOR UPDATE":" FOR SHARE";
      const o=await tx.one(`SELECT id,order_no "orderNo",business_date::text "businessDate",display_order_no "displayOrderNo",customer_id "customerId",channel,
        payment_status "paymentStatus",fulfillment_status "fulfillmentStatus" FROM orders WHERE id=$1`+lock,[id]);
      if(!o)return;
      o.stores=await tx.many(`SELECT id "merchantOrderId",merchant_id "merchantId",kitchen_status "kitchenStatus"
        FROM merchant_orders WHERE order_id=$1 ORDER BY id FOR SHARE`,[id]);
      o.tasks=await tx.many(`SELECT id "taskId",runner_id "runnerId",status,messaging_epoch::text epoch
        FROM delivery_tasks WHERE order_id=$1 ORDER BY id FOR SHARE`,[id]);
      o.grants=await tx.many("SELECT * FROM order_support_grants WHERE order_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE",[id]);
      return o;
    },
    find:b=>tx.one(`SELECT * FROM order_threads WHERE order_id=$1 AND staff_id=$2 AND kind=$3
      AND scope_id=$4 AND epoch=$5`,[b.order_id,b.staff_id,b.kind,b.scope_id,b.epoch]),
    prior:(actor,key)=>tx.one("SELECT * FROM order_thread_actions WHERE actor=$1 AND key_hash=$2",[actor,key]),
    async limited(actor,oid){
      const x=await tx.one(`SELECT count(*)>=20 OR count(*) FILTER(WHERE order_id=$2)>=6 AS limited
        FROM order_thread_actions WHERE actor=$1 AND action IN ('send','order-threads')
        AND created_at>clock_timestamp()-interval '60 seconds'`,[actor,oid]);
      return x.limited;
    },
    grant:g=>tx.query("INSERT INTO order_support_grants(id,order_id,staff_id,expires_at) VALUES($1,$2,$3,$4)",
      [g.id,g.order_id,g.staff_id,g.expires_at]),
    save:t=>tx.query(`INSERT INTO order_threads(id,order_id,customer_id,staff_id,kind,scope_id,epoch,messages,customer_read,staff_read)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO UPDATE SET messages=excluded.messages,
      customer_read=excluded.customer_read,staff_read=excluded.staff_read`,
      [t.id,t.order_id,t.customer_id,t.staff_id,t.kind,t.scope_id,t.epoch,JSON.stringify(t.messages),t.customer_read,t.staff_read]),
    log:x=>tx.query(`INSERT INTO order_thread_actions(actor,key_hash,digest,order_id,action,ref,seq)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[x.actor,x.key_hash,x.digest,x.order_id,x.action,x.ref,x.seq])
  },a,r);
}).catch(async err=>{
  if(err.rbacAudit)await require("./admin_rbac").recordDeniedAudit(db,err);
  throw err;
});
