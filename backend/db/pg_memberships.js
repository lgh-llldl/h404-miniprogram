"use strict";

const { plans } = require("../../data/vip-config");
const { fail } = require("../mock/lib/quote");

function memberships({ db, id, insertOutbox, releaseReservations }) {
  const availableSql = `coalesce(sum(CASE
      WHEN action IN ('grant','release','restore') THEN quantity
      WHEN action IN ('reserve','expire') THEN -quantity ELSE 0 END),0)::int`;

  async function balance(tx, mid) {
    const row = await tx.one(`SELECT ${availableSql} AS n
      FROM entitlement_ledger WHERE membership_id=$1`, [mid]);
    return row.n;
  }

  async function post(tx, mid, action, quantity, orderId, requestId, operationRef = orderId) {
    if (!quantity && action !== "apply") return;
    if (quantity) {
      await tx.query(`INSERT INTO entitlement_ledger
        (id,user_id,membership_id,entitlement_type,order_id,action,quantity,operation_key)
        SELECT $1,user_id,id,'noodle_free_use',$3,$4,$5,$6 FROM memberships WHERE id=$2`,
      [id("el"), mid, orderId, action, quantity, [mid, action, operationRef].join(":")]);
    }
    const m = await tx.one("SELECT * FROM memberships WHERE id=$1", [mid]);
    // The event contract calls a returned use "release". SQL distinguishes undoing a consume.
    const eventAction = action === "restore" ? "release" : m.status === "refunded" ? "revoke" : action;
    await insertOutbox(tx, {
      eventType: "entitlement.updated", aggregateType: "membership", aggregateId: mid,
      aggregateVersion: m.version, requestId,
      data: { membershipId: mid, userId: m.user_id, action: eventAction, quantity, orderId: orderId || undefined,
        occurredAt: new Date().toISOString(), remainingFreeUses: m.status === "active" ? await balance(tx, mid) : 0 }
    });
  }

  async function close(tx, orderId, purchaseId, requestId, failed = false) {
    await tx.query(`UPDATE payments SET status=$3,version=version+1,updated_at=now()
      WHERE (order_id=$1 OR membership_purchase_id=$2) AND status IN ('created','pending')`,
    [orderId, purchaseId, failed ? "failed" : "closed"]);
    await tx.query(`UPDATE membership_purchases SET payment_status='closed',membership_status='expired',
      version=version+1,updated_at=now() WHERE (id=$1 OR order_id=$2) AND payment_status='unpaid'`, [purchaseId, orderId]);
    if (!orderId) return;
    const o = await tx.one(`UPDATE orders SET payment_status='closed',fulfillment_status='cancelled',
      version=version+1,updated_at=now() WHERE id=$1 AND payment_status='unpaid' RETURNING *`, [orderId]);
    if (!o) return;
    await releaseReservations(tx, orderId);
    await settle(tx, orderId, "release", requestId);
  }

  async function settle(tx, orderId, action, requestId) {
    const order = await tx.one("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [orderId]);
    if (!order?.membership_id) return false;
    const { reserved } = await tx.one(`SELECT sum(CASE WHEN action='reserve' THEN quantity
      WHEN action IN ('release','consume') THEN -quantity ELSE 0 END)::int reserved
      FROM entitlement_ledger WHERE order_id=$1`, [orderId]);
    if (!reserved) return false;
    if (action === "consume" && !["paid", "refund_pending"].includes(order.payment_status))
      fail("ORDER_STATE_CONFLICT", "未支付订单不能核销");
    await post(tx, order.membership_id, action, reserved, orderId, requestId);
    return true;
  }

  function transition(action) {
    return (orderId, requestId) => db.withTransaction(async tx => {
      const order = await tx.one("SELECT customer_id FROM orders WHERE id=$1", [orderId]);
      if (!order) fail("NOT_FOUND", "订单不存在", 404);
      await lock(tx, order.customer_id, requestId);
      return settle(tx, orderId, action, requestId);
    });
  }

  // Serialize even the first purchase (there may be no cycle to lock yet).
  async function lock(tx, user, requestId) {
    await tx.one("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
    const stale = await tx.many(`SELECT o.id FROM orders o JOIN quotes q ON q.id=o.quote_id
      LEFT JOIN memberships m ON m.id=o.membership_id WHERE o.customer_id=$1 AND o.payment_status='unpaid'
      AND (q.expires_at<=clock_timestamp() OR m.expires_at<=clock_timestamp() OR m.status<>'active')`, [user]);
    for (const o of stale) await close(tx, o.id, null, requestId);
    for (const p of await tx.many(`SELECT id FROM membership_purchases WHERE user_id=$1 AND order_id IS NULL
      AND payment_status='unpaid' AND created_at+interval '5 minutes'<=clock_timestamp()`, [user])) {
      await close(tx, null, p.id, requestId);
    }
    const expired = await tx.many(`UPDATE memberships SET status='expired',version=version+1,updated_at=now()
      WHERE user_id=$1 AND status='active' AND expires_at<=clock_timestamp() RETURNING *`, [user]);
    for (const m of expired) {
      await tx.query("UPDATE membership_purchases SET membership_status='expired',version=version+1 WHERE id=$1", [m.purchase_id]);
      await post(tx, m.id, "expire", await balance(tx, m.id), null, requestId, "expiry");
    }
  }

  async function context(tx, user, channel) {
    const m = await tx.one(`SELECT *,start_at<=clock_timestamp() AND expires_at>clock_timestamp()
      AND status='active' AS active FROM memberships WHERE user_id=$1 AND channel=$2
      ORDER BY (status='active') DESC,created_at DESC LIMIT 1 FOR UPDATE`, [user, channel]);
    return { member: m?.active ? { membershipId: m.id } : null,
      revision: m ? [m.id, m.status, m.version].join(":") : null,
      available: m?.active ? await balance(tx, m.id) : 0, cycle: m };
  }

  async function me(tx, user) {
    const items = [];
    for (const { channel, passId } of Object.values(plans)) {
      const { member, available, cycle } = await context(tx, user, channel);
      const pending = await tx.one(`SELECT membership_status FROM membership_purchases WHERE user_id=$1
        AND channel=$2 AND payment_status IN ('unpaid','refund_pending')`, [user, channel]);
      items.push({ channel, passId, active: !!member, status: member ? "active" : pending?.membership_status || "inactive",
        membershipId: member?.membershipId || null, startAt: member ? cycle.start_at : null,
        expiresAt: member ? cycle.expires_at : null, remainingFreeNoodleUses: available,
        remainingDays: member ? Math.ceil((cycle.expires_at - Date.now()) / 86400000) : 0 });
    }
    return { serverTime: new Date(), account: user, items };
  }

  function view(p) {
    return { purchaseId: p.id, purchaseNo: p.purchase_no, userId: p.user_id, channel: p.channel,
      orderId: p.order_id, passId: plans[p.channel].passId, planId: p.plan_id, priceFen: p.price_fen,
      durationSeconds: p.duration_seconds, freeUses: p.noodle_free_uses_per_period || 0,
      paymentStatus: p.payment_status, membershipStatus: p.membership_status, createdAt: p.created_at,
      remainingFreeNoodleUses: p.remaining || 0, usage: p.usage || [],
      paidAt: p.paid_at, expiresAt: p.expires_at, membershipId: p.mid, paymentId: p.pid,
      payChannel: p.pay_channel, amountFen: p.amount_fen, refundId: p.rid,
      refundStatus: p.refund_status === "pending" ? "pending_review" : p.refund_status,
      refundedFen: p.refund_status === "succeeded" ? p.price_fen : 0, mockBilling: true };
  }

  async function history(tx, user, limit, offset) {
    const rows = await tx.many(`SELECT p.*,plan.duration_seconds,plan.noodle_free_uses_per_period,m.id mid,m.expires_at,b.id pid,b.channel pay_channel,b.amount_fen,
      r.id rid,r.status refund_status,
      CASE WHEN m.status='active' AND m.expires_at>clock_timestamp() THEN
        (SELECT ${availableSql}
          FROM entitlement_ledger WHERE membership_id=m.id) END remaining,
      (SELECT jsonb_agg(payload ORDER BY aggregate_version) FROM outbox_events
        WHERE aggregate_id=m.id AND event_type='entitlement.updated') usage
      FROM membership_purchases p JOIN membership_plans plan ON plan.id=p.plan_id
      LEFT JOIN memberships m ON m.purchase_id=p.id
      LEFT JOIN payments b ON b.membership_purchase_id=p.id
      LEFT JOIN refunds r ON r.membership_purchase_id=p.id AND r.payment_id=b.id
      WHERE ($1::text IS NULL OR p.user_id=$1) ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`, [user, limit, offset]);
    const { total } = await tx.one(`SELECT count(*)::int total FROM membership_purchases
      WHERE $1::text IS NULL OR user_id=$1`, [user]);
    return { items: rows.map(view), total };
  }

  async function enabledPlan(tx, channel) {
    const row = await tx.one("SELECT * FROM membership_plans WHERE channel=$1 AND enabled FOR SHARE", [channel]);
    if (!row) fail("ORDER_STATE_CONFLICT", "月卡不可购买");
    return row;
  }

  async function purchase(tx, user, { channel, passId, agreed }, orderId) {
    const plan = plans[channel];
    if (typeof channel !== "string" || !Object.hasOwn(plans, channel) || (passId && passId !== plan.passId))
      fail("CHANNEL_MISMATCH", "月卡与业务不符", 400);
    if (agreed !== true) fail("AGREEMENT_REQUIRED", "请先同意会员服务协议", 400);
    if ((await context(tx, user, channel)).member) fail("MEMBER_ALREADY_ACTIVE", "有效期内禁止重复购买");
    if (await tx.one(`SELECT id FROM membership_purchases WHERE user_id=$1 AND channel=$2
      AND payment_status IN ('unpaid','refund_pending')`, [user, channel])) fail("PAYMENT_PENDING", "已有待付款或售后申请");
    const row = await enabledPlan(tx, channel);
    const p = await tx.one(`INSERT INTO membership_purchases
      (id,purchase_no,user_id,plan_id,channel,price_fen,payment_status,membership_status,rule_version,order_id,agreed_at)
      VALUES ($1,$2,$3,$4,$5,$6,'unpaid','pending_payment',$7,$8,now()) RETURNING *`,
    [id("mp"), id("M"), user, row.id, channel, row.price_fen, row.rule_version, orderId]);
    return view({ ...row, ...p });
  }

  async function activate(tx, p, payment, paidAt, requestId) {
    const row = await enabledPlan(tx, p.channel);
    if (row.id !== p.plan_id || row.price_fen !== p.price_fen || row.rule_version !== p.rule_version)
      fail("ORDER_STATE_CONFLICT", "月卡方案已变更");
    await tx.query(`UPDATE membership_purchases SET payment_status='paid',membership_status='active',
      paid_at=$2,version=version+1,updated_at=now() WHERE id=$1`, [p.id, paidAt]);
    const m = await tx.one(`INSERT INTO memberships(id,user_id,channel,purchase_id,status,start_at,expires_at)
      VALUES($1,$2,$3,$4,'active',$5,$5::timestamptz+$6::int * interval '1 second') RETURNING *`,
    [id("mem"), p.user_id, p.channel, p.id, paidAt, row.duration_seconds]);
    const data = { membershipId: m.id, membershipPurchaseId: p.id, paymentId: payment.id,
      passId: plans[p.channel].passId, userId: p.user_id, channel: p.channel, startAt: m.start_at,
      expiresAt: m.expires_at, priceFen: p.price_fen, mock: true };
    await insertOutbox(tx, { eventType: "membership.activated", aggregateType: "membership",
      aggregateId: m.id, aggregateVersion: 1, requestId, data });
    await post(tx, m.id, "grant", row.noodle_free_uses_per_period || 0, null, requestId);
    return { ...data, purchaseId: p.id, status: "active" };
  }

  async function apply(tx, order, combined, requestId) {
    const mid = order.membership_id;
    if (!mid) return;
    const { n } = await tx.one("SELECT sum(noodle_free_qty)::int n FROM order_items WHERE order_id=$1", [order.id]);
    if (combined) await post(tx, mid, "reserve", n, order.id, requestId);
    await tx.query(`UPDATE memberships SET used_delivery_waiver=true,used_min_waiver=used_min_waiver OR $2,
      used_noodle_free=used_noodle_free OR $3,version=version+1,updated_at=now() WHERE id=$1`,
    [mid, order.subtotal_fen < plans[order.channel].minSubtotalFen, n > 0]);
    await post(tx, mid, "apply", 0, order.id, requestId);
  }

  function refundView(r) {
    return { refundId: r.id, paymentId: r.payment_id, orderId: r.order_id || undefined,
      membershipPurchaseId: r.membership_purchase_id || undefined, amountFen: r.amount_fen,
      status: r.status === "pending" ? "pending_review" : r.status, review: r.status === "pending", mock: true };
  }

  async function finishRefund(tx, r, requestId) {
    if (r.membership_purchase_id) {
      const m = await tx.one(`UPDATE memberships SET status='refunded',version=version+1,updated_at=now()
        WHERE purchase_id=$1 RETURNING *`, [r.membership_purchase_id]);
      await post(tx, m.id, "expire", await balance(tx, m.id), null, requestId, `refund:${r.id}`);
      await tx.query(`UPDATE membership_purchases SET payment_status='refunded',membership_status='refunded',
        version=version+1,updated_at=now() WHERE id=$1`, [r.membership_purchase_id]);
    } else {
      const provided = await tx.one(`SELECT o.id FROM orders o WHERE o.id=$1 AND
        (o.fulfillment_status IN ('ready','delivering','delivered') OR EXISTS
          (SELECT 1 FROM merchant_orders WHERE order_id=o.id AND kitchen_status='ready'))`, [r.order_id]);
      await tx.query(`UPDATE orders SET payment_status='refunded',fulfillment_status='cancelled',
        version=version+1,updated_at=now() WHERE id=$1`, [r.order_id]);
      await tx.query("UPDATE merchant_orders SET kitchen_status='cancelled',version=version+1 WHERE order_id=$1", [r.order_id]);
      if (!provided) await settle(tx, r.order_id, "release", requestId);
    }
    const done = await tx.one(`UPDATE refunds SET status='succeeded',version=version+1,updated_at=now()
      WHERE id=$1 RETURNING *`, [r.id]);
    return notifyRefund(tx, done, requestId);
  }

  async function notifyRefund(tx, r, requestId) {
    const data = refundView(r);
    await insertOutbox(tx, { eventType: "refund.updated", aggregateType: "refund", aggregateId: r.id,
      aggregateVersion: r.version, requestId, data });
    return data;
  }

  async function approve(tx, rid, reason, actor, requestId) {
    const r = await tx.one("SELECT * FROM refunds WHERE id=$1 AND payment_id IS NOT NULL FOR UPDATE", [rid]);
    if (!r) fail("NOT_FOUND", "退款单不存在", 404);
    if (r.status === "succeeded") return refundView(r);
    if (r.status !== "pending") fail("ORDER_STATE_CONFLICT", "退款状态异常");
    if (typeof reason !== "string" || !reason.trim()) fail("VALIDATION_ERROR", "人工审核须注明原因", 400);
    await tx.query(`INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id,before_diff,after_diff)
      VALUES($1,$2,'refund.approve',$3,$4,$5,'{"status":"pending"}','{"status":"succeeded"}')`, [id("audit"), actor, rid, reason.trim(), requestId]);
    return finishRefund(tx, r, requestId);
  }

  async function refund(tx, user, target, pass, onlyClose, reason, requestId) {
    const row = await tx.one(pass
      ? "SELECT * FROM membership_purchases WHERE id=$1 AND user_id=$2 FOR UPDATE"
      : "SELECT * FROM orders WHERE id=$1 AND customer_id=$2 FOR UPDATE", [target, user]);
    if (!row && await tx.one(pass ? "SELECT id FROM membership_purchases WHERE id=$1" :
      "SELECT id FROM orders WHERE id=$1",[target])) fail("FORBIDDEN","无权限",403);
    if (!row) fail("NOT_FOUND", "订单不存在", 404);
    if (row.payment_status === "unpaid") {
      await close(tx, pass ? row.order_id : target, pass ? target : null, requestId);
      return { paymentStatus: "closed" };
    }
    if (onlyClose) fail("ORDER_STATE_CONFLICT", "已支付");
    const column = pass ? "membership_purchase_id" : "order_id";
    const old = await tx.one(`SELECT * FROM refunds WHERE ${column}=$1 AND payment_id IS NOT NULL`, [target]);
    if (old) return refundView(old);
    if (row.payment_status !== "paid") fail("ORDER_STATE_CONFLICT", "不可退款");
    const pay = await tx.one(`SELECT * FROM payments WHERE ${column}=$1 AND status='succeeded' FOR UPDATE`, [target]);
    let review;
    if (pass) {
      const m = await tx.one("SELECT * FROM memberships WHERE purchase_id=$1 FOR UPDATE", [target]);
      review = m.status === "expired" || m.used_delivery_waiver || m.used_min_waiver || m.used_noodle_free ||
        !!await tx.one(`SELECT 1 FROM orders WHERE membership_id=$1 AND paid_at IS NOT NULL
          UNION ALL SELECT 1 FROM entitlement_ledger WHERE membership_id=$1
          HAVING sum(CASE WHEN action='reserve' THEN quantity WHEN action IN ('release','consume') THEN -quantity ELSE 0 END)>0
            OR sum(CASE WHEN action='consume' THEN quantity WHEN action='restore' THEN -quantity ELSE 0 END)>0
          LIMIT 1`, [m.id]);
      for (const o of await tx.many("SELECT id FROM orders WHERE membership_id=$1 AND payment_status='unpaid'", [m.id])) {
        await close(tx, o.id, null, requestId);
      }
      if (review) {
        await tx.query("UPDATE memberships SET status='refund_pending',version=version+1 WHERE id=$1 AND status='active'", [m.id]);
        await tx.query("UPDATE membership_purchases SET payment_status='refund_pending',membership_status='refund_pending',version=version+1 WHERE id=$1", [target]);
      }
    } else {
      review = !!await tx.one("SELECT id FROM merchant_orders WHERE order_id=$1 AND kitchen_status<>'pending' LIMIT 1", [target]);
      if (review) await tx.query("UPDATE orders SET payment_status='refund_pending',version=version+1 WHERE id=$1", [target]);
    }
    const r = await tx.one(`INSERT INTO refunds(id,refund_no,${column},payment_id,amount_fen,reason,channel,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [id("rf"), id("R"), target, pay.id,
      pass ? row.price_fen : row.total_fen, reason || "顾客申请售后", pay.channel, review ? "pending" : "refund_pending"]);
    const data = await notifyRefund(tx, r, requestId);
    return review ? data : finishRefund(tx, r, requestId);
  }

  return { consumeNoodleEntitlement: transition("consume"), releaseNoodleEntitlement: transition("release"),
    lock, context, me, history, purchase, activate, post, apply, close, refund, approve };
}

module.exports = { memberships };
