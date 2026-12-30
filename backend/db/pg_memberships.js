"use strict";
const { exceptionMarker } = require("./payment/shared");

const { plans } = require("../../data/vip-config");
const { fail } = require("../mock/lib/quote");

function memberships({ adapter, db, id, insertOutbox, releaseReservations }) {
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
    const closed = await tx.many(`UPDATE payments SET status=$3,version=version+1,updated_at=now()
      WHERE (order_id=$1 OR membership_purchase_id=$2) AND status IN ('created','pending') RETURNING *`,
    [orderId, purchaseId, failed ? "failed" : "closed"]);
    if (failed) for (const payment of closed) {
      await insertOutbox(tx, {
        eventType: "payment.exception", aggregateType: "payment", aggregateId: payment.id,
        aggregateVersion: payment.version, requestId,
        data: { paymentId: payment.id, orderId, membershipPurchaseId: purchaseId, code: "failed", status: "failed" }
      });
    }
    await tx.query(`UPDATE membership_purchases SET payment_status='closed',membership_status='expired',
      version=version+1,updated_at=now() WHERE (id=$1 OR order_id=$2) AND payment_status='unpaid'`, [purchaseId, orderId]);
    if (!orderId) return;
    const o = await tx.one(`UPDATE orders SET payment_status='closed',fulfillment_status='cancelled',
      version=version+1,updated_at=now() WHERE id=$1 AND payment_status='unpaid' RETURNING *`, [orderId]);
    if (!o) return;
    await insertOutbox(tx, {
      eventType: "order.cancelled", aggregateType: "order", aggregateId: orderId,
      aggregateVersion: o.version, requestId, data: { orderId, channel: o.channel, status: "cancelled" }
    });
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
    if (action === "consume" && !["paid", "partially_refunded"].includes(order.payment_status))
      fail("ORDER_STATE_CONFLICT", "未支付订单不能核销");
    await post(tx, order.membership_id, action, reserved, orderId, requestId);
    // The ledger trigger already advanced the membership version for this consume.
    if (action === "consume")
      await tx.query("UPDATE memberships SET used_noodle_free=true WHERE id=$1", [order.membership_id]);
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

  async function lockReleaseBatch(tx, orders) {
    await tx.query(`SELECT id FROM skus WHERE id IN
      (SELECT sku_id FROM order_items WHERE order_id=ANY($1)) ORDER BY id FOR UPDATE`,
      [orders.map(o => o.id)]);
  }

  // Serialize even the first purchase (there may be no cycle to lock yet).
  async function lock(tx, user, requestId, deferSweep) {
    await tx.one("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
    const stale = await tx.many(`SELECT o.id FROM orders o JOIN quotes q ON q.id=o.quote_id
      LEFT JOIN memberships m ON m.id=o.membership_id WHERE o.customer_id=$1 AND o.payment_status='unpaid'
      AND (q.expires_at<=clock_timestamp() OR m.expires_at<=clock_timestamp() OR m.status<>'active')`, [user]);
    if (stale.length) {
      if (deferSweep) deferSweep();
      await lockReleaseBatch(tx, stale);
    }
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
    const rows = await tx.many(`SELECT p.*,coalesce((p.benefit_snapshot->>'member_duration_seconds')::int,plan.duration_seconds) duration_seconds,coalesce((p.benefit_snapshot->>'noodle_free_uses_per_period')::int,plan.noodle_free_uses_per_period) noodle_free_uses_per_period,m.id mid,m.expires_at,b.id pid,b.channel pay_channel,b.amount_fen,
      r.id rid,r.status refund_status,
      CASE WHEN m.status='active' AND m.expires_at>clock_timestamp() THEN
        (SELECT ${availableSql}
          FROM entitlement_ledger WHERE membership_id=m.id) END remaining,
      (SELECT jsonb_agg(payload ORDER BY aggregate_version) FROM outbox_events
        WHERE aggregate_id=m.id AND event_type='entitlement.updated') usage
      FROM membership_purchases p JOIN membership_plans plan ON plan.id=p.plan_id
      LEFT JOIN memberships m ON m.purchase_id=p.id
      LEFT JOIN payments b ON b.membership_purchase_id=p.id
      LEFT JOIN LATERAL (
        SELECT id,status FROM refunds WHERE membership_purchase_id=p.id AND payment_id=b.id
          AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%'
        ORDER BY (status='failed'),created_at DESC,id DESC LIMIT 1
      ) r ON true
      WHERE ($1::text IS NULL OR p.user_id=$1) ORDER BY p.created_at DESC,p.id DESC LIMIT $2 OFFSET $3`, [user, limit, offset]);
    const { total } = await tx.one(`SELECT count(*)::int total FROM membership_purchases
      WHERE $1::text IS NULL OR user_id=$1`, [user]);
    return { items: rows.map(view), total };
  }

  async function enabledPlan(tx, channel) {
    const row = await tx.one("SELECT * FROM membership_plans WHERE channel=$1 AND enabled FOR SHARE", [channel]);
    if (!row) fail("ORDER_STATE_CONFLICT", "月卡不可购买");
    return row;
  }

  async function purchase(tx, user, { channel, passId, agreed }, orderId, snapshot) {
    const plan = plans[channel];
    if (typeof channel !== "string" || !Object.hasOwn(plans, channel) || (passId && passId !== plan.passId))
      fail("CHANNEL_MISMATCH", "月卡与业务不符", 400);
    if (agreed !== true) fail("AGREEMENT_REQUIRED", "请先同意会员服务协议", 400);
    if ((await context(tx, user, channel)).member) fail("MEMBER_ALREADY_ACTIVE", "有效期内禁止重复购买");
    if (await tx.one(`SELECT id FROM membership_purchases WHERE user_id=$1 AND channel=$2
      AND payment_status IN ('unpaid','refund_pending')`, [user, channel])) fail("PAYMENT_PENDING", "已有待付款或售后申请");
    const row = await require("./pg_admin").plan(tx, await enabledPlan(tx, channel), snapshot);
    const p = await tx.one(`INSERT INTO membership_purchases
      (id,purchase_no,user_id,plan_id,channel,price_fen,payment_status,membership_status,rule_version,order_id,agreed_at,benefit_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,'unpaid','pending_payment',$7,$8,now(),$9) RETURNING *`,
    [id("mp"), id("M"), user, row.id, channel, row.price_fen, row.rule_version, orderId,row.config]);
    return view({ ...row, ...p });
  }

  async function activate(tx, p, payment, paidAt, requestId) {
    const row = await enabledPlan(tx, p.channel);
    const snapshot=p.benefit_snapshot;
    if(snapshot) Object.assign(row,{price_fen:snapshot.member_price_fen,rule_version:snapshot.revision,
      duration_seconds:snapshot.member_duration_seconds,noodle_free_uses_per_period:snapshot.noodle_free_uses_per_period});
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
    await tx.query(`UPDATE memberships SET
      used_delivery_waiver=used_delivery_waiver OR $2 < p.delivery_fee_fen,
      used_min_waiver=used_min_waiver OR $3 < p.min_subtotal_fen,
      version=version+1,updated_at=now()
      FROM channel_pricing p WHERE memberships.id=$1 AND p.channel=$4 AND p.revision=$5`,
    [mid, order.delivery_fee_fen, order.subtotal_fen, order.channel, order.pricing_revision]);
    await post(tx, mid, "apply", 0, order.id, requestId);
  }

  function refundView(r) {
    return { refundId: r.id, paymentId: r.payment_id, orderId: r.order_id || undefined,
      membershipPurchaseId: r.membership_purchase_id || undefined, amountFen: r.amount_fen,
      status: r.status === "pending" ? "pending_review" : r.status, review: r.status === "pending", mock: true };
  }

  async function auditMissingTrade(tx, r, requestId) {
    await tx.query(`INSERT INTO audit_logs(id,action,business_id,summary,request_id)
      VALUES($1,'refund.missing_trade',$2,'渠道交易号缺失，需人工核查',$3)`, [id("audit"), r.id, requestId]);
  }

  async function priorRefunds(tx, r) {
    return await tx.one(`SELECT coalesce(sum(amount_fen),0)::int total FROM refunds
      WHERE payment_id=$1 AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%' AND id<>$2 AND status IN ('succeeded','refund_pending')`, [r.payment_id, r.id]);
  }

  async function finishRefund(tx, r, requestId) {
    const payment = await tx.one("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [r.payment_id]);
    if (!payment || payment.status !== "succeeded" || payment.channel !== r.channel ||
        (r.order_id && payment.order_id !== r.order_id) ||
        (r.membership_purchase_id && payment.membership_purchase_id !== r.membership_purchase_id))
      fail("ORDER_STATE_CONFLICT", "退款渠道或原单不匹配");
    const prior = await priorRefunds(tx, r);
    const { paymentInput, guardRefund } = require("./payment/shared");
    const input = { ...paymentInput(payment, adapter), refundedFen: prior.total,
      refundFen: r.amount_fen, refundNo: r.refund_no };
    guardRefund(input);
    if (adapter.provider !== "wechat_v3")
      return applyRefund(tx, r, payment, await adapter.refund(input), requestId);

    if (!input.channelTradeNo?.trim()) return refundView(r);
    if (r.status === "pending") {
      r = await tx.one("UPDATE refunds SET status='refund_pending',version=version+1 WHERE id=$1 RETURNING *", [r.id]);
      await notifyRefund(tx, r, requestId);
    } else {
      if (r.membership_purchase_id) {
        await tx.query("UPDATE memberships SET status='refund_pending',version=version+1 WHERE purchase_id=$1 AND status='active'", [r.membership_purchase_id]);
        await tx.query("UPDATE membership_purchases SET payment_status='refund_pending',membership_status='refund_pending',version=version+1 WHERE id=$1", [r.membership_purchase_id]);
      } else {
        await tx.query("UPDATE orders SET payment_status='refund_pending',version=version+1 WHERE id=$1", [r.order_id]);
      }
    }
    return { data: refundView(r), dispatch: { ...input, version: r.version } };
  }

  async function loadRefund(rid) {
    const r = await db.one(`SELECT *, updated_at + $2 * interval '1 millisecond' <= clock_timestamp() AS expired
      FROM refunds WHERE id=$1 AND payment_id IS NOT NULL`, [rid, adapter.refundLeaseMs]);
    if (!r) fail("NOT_FOUND", "退款单不存在", 404);
    return { r, payment: await checkAdapter(db, r) };
  }

  async function checkAdapter(tx, r) {
    const payment = require("./payment/shared").paymentInput(
      await tx.one("SELECT * FROM payments WHERE id=$1", [r.payment_id]), adapter);
    if (payment.channel !== r.channel) fail("ORDER_STATE_CONFLICT", "退款渠道不匹配", 409);
    return payment;
  }

  async function currentRefund(rid) {
    return refundView((await loadRefund(rid)).r);
  }

  // Only a verified CLOSED may create a successor. Replaying the same retry
  // always selects the same successor, even after it reaches a terminal state.
  async function retryExceptionRefund(rid, requestId = require("node:crypto").randomUUID()) {
    require("./payment/shared").requireOutsideTransaction(db, adapter);
    const next = await db.withTransaction(async tx => {
      const r = await tx.one("SELECT * FROM refunds WHERE id=$1 FOR UPDATE", [rid]);
      if (adapter.provider !== "wechat_v3" || !r?.id.startsWith("exc:") || r.status !== "failed")
        fail("ORDER_STATE_CONFLICT", "仅可重试已关闭的异常退款");
      await checkAdapter(tx, r);
      const nextId = require("./payment/shared").exceptionSuccessor(rid);
      const suffix = nextId.split(":")[2];
      const created = await tx.one(`INSERT INTO refunds(id,refund_no,order_id,membership_purchase_id,
        payment_id,amount_fen,reason,channel,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'refund_pending') ON CONFLICT(id) DO NOTHING RETURNING *`,
        [nextId, "RX" + suffix, r.order_id, r.membership_purchase_id, r.payment_id, r.amount_fen, r.reason, r.channel]);
      if (created) await notifyRefund(tx, created, requestId);
      return nextId;
    });
    return syncRefund(next, requestId);
  }

  async function syncRefund(rid, requestId = require("node:crypto").randomUUID()) {
    require("./payment/shared").requireOutsideTransaction(db, adapter);
    const { r, payment } = await loadRefund(rid);
    if (r.status !== "refund_pending") return refundView(r);
    const input = { ...payment,
      refundFen: r.amount_fen, refundNo: r.refund_no };
    if (adapter.provider === "mock" && !exceptionMarker(r)) return refundView(r);
    if (exceptionMarker(r)) {
      input.channelTradeNo = await require("./payment/shared").refundTrade(db, r, payment.channelTradeNo);
      if (!input.channelTradeNo) fail("ORDER_STATE_CONFLICT", "异常交易流水缺失");
      input.amountFen = r.amount_fen;
      input.refundedFen = 0;
      if (adapter.provider === "mock") {
        return db.withTransaction(async tx => {
          const locked = await tx.one("SELECT * FROM refunds WHERE id=$1 FOR UPDATE", [rid]);
          if (locked.status !== "refund_pending") return refundView(locked);
          const original = await tx.one("SELECT * FROM payments WHERE id=$1", [locked.payment_id]);
          return applyRefund(tx, locked, original, await adapter.refund(input), requestId);
        });
      }
    } else {
      input.refundedFen = (await priorRefunds(db, r)).total;
    }
    if (!input.channelTradeNo?.trim()) {
      await auditMissingTrade(db, r, requestId);
      return refundView(r);
    }
    input.version = r.version;
    input.canTakeOver = r.version === 1 || r.expired;
    const firstException = rid.startsWith("exc:") && r.version === 1;
    return dispatchRefund(input, requestId, !firstException);
  }

  async function dispatchRefund(input, requestId, query = false) {
    let report = query ? await adapter.queryRefund(input) : null;
    if (!query || report.status === "not_found") {
      // Commit the claim before transport. A concurrent claim or result invalidates this snapshot.
      report = await require("./payment/shared").boundedSend(async claim => {
        const claimed = await db.one(`UPDATE refunds SET version=version+1,updated_at=clock_timestamp()
          WHERE refund_no=$1 AND version=$2 AND status='refund_pending'
            AND channel_refund_no IS NULL
            AND ($3 OR ($4 AND updated_at + $5 * interval '1 millisecond' <= clock_timestamp()))
          RETURNING version`, [input.refundNo, input.version, !query || input.version === 1,
            input.canTakeOver, adapter.refundLeaseMs]);
        if (!claimed) return null;
        const verify = () => db.one(`SELECT $3::numeric -
            extract(epoch FROM clock_timestamp() - updated_at) * 1000 AS remaining
          FROM refunds WHERE refund_no=$1 AND version=$2 AND status='refund_pending'
            AND channel_refund_no IS NULL`, [input.refundNo, claimed.version, adapter.refundLeaseMs]);
        return adapter.refund({ ...input, sendClaim: { ...claim, verify } });
      });
      if (!report)
        return refundView(await db.one("SELECT * FROM refunds WHERE refund_no=$1", [input.refundNo]));
    }
    return db.withTransaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock_shared(404,708)");
      await tx.one(`SELECT u.id FROM users u JOIN (
        SELECT customer_id AS owner FROM orders WHERE id=$1 UNION SELECT user_id FROM membership_purchases WHERE id=$2
      ) t ON u.id=t.owner FOR UPDATE OF u`, [input.orderId, input.membershipPurchaseId]);
      const r = await tx.one("SELECT * FROM refunds WHERE refund_no=$1 FOR UPDATE", [input.refundNo]);
      if (r.status !== "refund_pending") return refundView(r);
      const payment = await tx.one("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [r.payment_id]);
      return applyRefund(tx, r, payment, report, requestId);
    });
  }

  async function applyRefund(tx, r, payment, report, requestId) {
    const expected = { ...r, payment_no: payment.payment_no,
      channel_trade_no: await require("./payment/shared").refundTrade(tx, r, payment.channel_trade_no),
      status: report.status === "processing" ? "refund_pending" : "succeeded",
      channel_refund_no: r.channel_refund_no ?? report.channelRefundNo };
    const { reconcileRefund, sameRefund } = require("./payment/shared");
    const result = reconcileRefund(expected, report);
    await require("./payment/records").record(tx, r, report, result, true);
    if (report.status === "abnormal")
      await tx.query(`INSERT INTO audit_logs(id,action,business_id,summary,request_id)
        VALUES($1,'refund.abnormal',$2,'ABNORMAL 需人工核查',$3)`, [id("audit"), r.id, requestId]);
    // Only an authenticated CLOSED for this exact attempt can release the reserved amount.
    const closed = report.status === "closed" && sameRefund(expected, report);
    const status = result === "matched" ? "succeeded" : closed ? "failed" : "refund_pending";
    if (status === r.status && r.channel_refund_no) return refundView(r);
    const done = await tx.one(`UPDATE refunds SET status=$2,channel_refund_no=$3,version=version+1,updated_at=now()
      WHERE id=$1 RETURNING *`, [r.id, status, expected.channel_refund_no]);
    if (exceptionMarker(r)) {
      await tx.query(`INSERT INTO audit_logs(id,action,business_id,summary,request_id)
        VALUES($1,'refund.exception',$2,$3,$4)`, [id("audit"), r.id, report.status, requestId]);
      return notifyRefund(tx, done, requestId);
    }
    if (closed) {
      if (r.membership_purchase_id) {
        const m = await tx.one(`UPDATE memberships SET status=CASE
          WHEN status='expired' OR expires_at<=clock_timestamp() THEN 'expired' ELSE 'active' END,
          version=version+1 WHERE purchase_id=$1 RETURNING id,status`, [r.membership_purchase_id]);
        if (m.status === "expired")
          await post(tx, m.id, "expire", await balance(tx, m.id), null, requestId, "expiry");
        await tx.query(`UPDATE membership_purchases SET payment_status='paid',membership_status=$2,
          version=version+1 WHERE id=$1`, [r.membership_purchase_id, m.status]);
      } else {
        await tx.query(`UPDATE orders SET payment_status=CASE WHEN EXISTS(
          SELECT FROM refunds WHERE order_id=$1 AND status='succeeded' AND id NOT LIKE 'exc:%'
          AND refund_no NOT LIKE 'exc:%') THEN 'partially_refunded' ELSE 'paid' END,
          version=version+1 WHERE id=$1`, [r.order_id]);
      }
    }
    if (status !== "succeeded") return notifyRefund(tx, done, requestId);
    if (r.membership_purchase_id) {
      const m = await tx.one(`UPDATE memberships SET status='refunded',version=version+1,updated_at=now()
        WHERE purchase_id=$1 RETURNING *`, [r.membership_purchase_id]);
      await post(tx, m.id, "expire", await balance(tx, m.id), null, requestId, `refund:${r.id}`);
      await tx.query(`UPDATE membership_purchases SET payment_status='refunded',membership_status='refunded',
        version=version+1,updated_at=now() WHERE id=$1`, [r.membership_purchase_id]);
    } else {
      const partial = await tx.one(`UPDATE orders SET payment_status='partially_refunded',
        version=version+1,updated_at=now() WHERE id=$1 AND total_fen>(
          SELECT sum(amount_fen) FROM refunds WHERE order_id=$1 AND status='succeeded'
          AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%') RETURNING id`, [r.order_id]);
      if (partial) return notifyRefund(tx, done, requestId);
      const provided = await tx.one(`SELECT o.id FROM orders o WHERE o.id=$1 AND
        (o.fulfillment_status IN ('ready','delivering','delivered') OR EXISTS
          (SELECT 1 FROM merchant_orders WHERE order_id=o.id AND kitchen_status='ready'))`, [r.order_id]);
      const order = await tx.one(`UPDATE orders SET payment_status='refunded',fulfillment_status='cancelled',
        version=version+1,updated_at=now() WHERE id=$1 RETURNING version`, [r.order_id]);
      const stores = await tx.many(`SELECT id,merchant_id,kitchen_status FROM merchant_orders
        WHERE order_id=$1 AND kitchen_status<>'cancelled' ORDER BY merchant_id FOR UPDATE`, [r.order_id]);
      for (const store of stores) {
        await tx.query(`UPDATE merchant_orders SET kitchen_status='cancelled',version=version+1,
          updated_at=now() WHERE id=$1`, [store.id]);
        const eventId = await insertOutbox(tx, {
          eventType: "order.cancelled", aggregateType: "order", aggregateId: r.order_id,
          aggregateVersion: order.version, merchantId: store.merchant_id, requestId,
          dedupeKey: `order.cancelled:${r.order_id}:${order.version}:stop:${store.id}`,
          data: { orderId: r.order_id, merchantOrderId: store.id, merchantId: store.merchant_id,
            kitchenStatus: "cancelled" }
        });
        await tx.query(`INSERT INTO status_history(id,entity_type,entity_id,from_status,to_status,reason,event_id)
          VALUES($1,'merchant_order',$2,$3,'cancelled','refund.succeeded',$4)`,
          [id("hist"), store.id, store.kitchen_status, eventId]);
        await tx.query(`INSERT INTO audit_logs(id,action,business_id,summary,before_diff,after_diff,request_id)
          VALUES($1,'merchant_order.cancelled',$2,'退款成功，取消商家子单',$3,$4,$5)`,
          [id("audit"), store.id, { kitchenStatus: store.kitchen_status },
            { kitchenStatus: "cancelled", refundId: r.id }, requestId]);
      }
      await tx.query(`UPDATE escalation_tasks SET status='cancelled',cancelled_at=now()
        WHERE business_type='merchant_order' AND status='pending'
        AND stage IN ('closed','sold_out','capacity','timeout','rejected')
        AND business_id IN (SELECT id FROM merchant_orders WHERE order_id=$1)`, [r.order_id]);
      // Serialize cancellations and first pickup even while the trip is open.
      await tx.query(`SELECT id FROM runner_trips WHERE id IN
        (SELECT trip_id FROM delivery_tasks WHERE order_id=$1) FOR UPDATE`, [r.order_id]);
      await tx.query(`UPDATE runner_trips SET status='exception',updated_at=now(),version=version+1
        WHERE status='locked' AND id IN (SELECT trip_id FROM delivery_tasks WHERE order_id=$1)`, [r.order_id]);
      await tx.query(`UPDATE delivery_tasks SET status='cancelled',updated_at=now(),version=version+1
        WHERE order_id=$1 AND status IN ('unassigned','assigned','picked_up','delivering','exception')`, [r.order_id]);
      await tx.query(`UPDATE runner_trips t SET status='cancelled',updated_at=now(),version=version+1
        WHERE status='open' AND id IN (SELECT trip_id FROM delivery_tasks WHERE order_id=$1)
        AND NOT EXISTS (SELECT FROM delivery_tasks WHERE trip_id=t.id AND status<>'cancelled')`, [r.order_id]);
      if (!provided) await settle(tx, r.order_id, "release", requestId);
    }
    return notifyRefund(tx, done, requestId);
  }

  async function notifyRefund(tx, r, requestId) {
    const data = refundView(r);
    await insertOutbox(tx, { eventType: "refund.updated", aggregateType: "refund", aggregateId: r.id,
      aggregateVersion: r.version, requestId, data });
    return data;
  }

  async function approve(tx, rid, reason, actor, requestId, refundFen) {
    let r = await tx.one("SELECT * FROM refunds WHERE id=$1 AND payment_id IS NOT NULL FOR UPDATE", [rid]);
    if (!r) fail("NOT_FOUND", "退款单不存在", 404);
    await checkAdapter(tx, r);
    if (["succeeded", "refund_pending", "failed"].includes(r.status)) return refundView(r);
    if (r.status !== "pending") fail("ORDER_STATE_CONFLICT", "退款状态异常");
    if (typeof reason !== "string" || !reason.trim()) fail("VALIDATION_ERROR", "人工审核须注明原因", 400);
    const requestedFen = r.amount_fen;
    if (refundFen !== undefined) {
      if (!r.order_id || !Number.isInteger(refundFen) || refundFen<=0 || refundFen>r.amount_fen)
        fail("VALIDATION_ERROR","商品退款金额无效",400);
      r = await tx.one("UPDATE refunds SET amount_fen=$2 WHERE id=$1 RETURNING *", [rid,refundFen]);
    }
    const result = await finishRefund(tx, r, requestId);
    const { status } = await tx.one("SELECT status FROM refunds WHERE id=$1", [rid]);
    await tx.query(`INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id,before_diff,after_diff,refund_amounts)
      VALUES($1,$2,'refund.approve',$3,$4,$5,$6,$7,$8)`, [
        id("audit"), actor, rid, reason.trim(), requestId, refundFen === undefined ? { status: "pending" } : { status: "pending", amountFen: requestedFen },
        refundFen === undefined ? { status } : { status, amountFen: r.amount_fen, deltaFen: r.amount_fen - requestedFen },
        { requestedFen, approvedFen: r.amount_fen, deltaFen: r.amount_fen - requestedFen },
      ]);
    return result;
  }

  async function reject(tx, rid, reason, actor, requestId) {
    const r = await tx.one("SELECT * FROM refunds WHERE id=$1 AND payment_id IS NOT NULL FOR UPDATE", [rid]);
    if (!r) fail("NOT_FOUND", "退款单不存在", 404);
    await checkAdapter(tx, r);
    if (r.status === "rejected") return refundView(r);
    if (r.status !== "pending") fail("ORDER_STATE_CONFLICT", "仅待人工审核的退款单可驳回");
    if (typeof reason !== "string" || !reason.trim()) fail("VALIDATION_ERROR", "人工审核须注明原因", 400);
    const done = await tx.one(
      "UPDATE refunds SET status='rejected',version=version+1,updated_at=now() WHERE id=$1 RETURNING *",
      [rid]
    );
    if (r.membership_purchase_id) {
      const m = await tx.one(
        "UPDATE memberships SET status=CASE WHEN expires_at<=now() THEN 'expired' ELSE 'active' END,version=version+1,updated_at=now() WHERE purchase_id=$1 AND status='refund_pending' RETURNING status",
        [r.membership_purchase_id]
      );
      if (m) {
        await tx.query(
          "UPDATE membership_purchases SET payment_status='paid',membership_status=$2,version=version+1,updated_at=now() WHERE id=$1",
          [r.membership_purchase_id, m.status]
        );
      }
    } else if (r.order_id) {
      await tx.query(
        `UPDATE orders SET payment_status=CASE WHEN EXISTS(
          SELECT FROM refunds WHERE order_id=$1 AND status='succeeded' AND id NOT LIKE 'exc:%'
          AND refund_no NOT LIKE 'exc:%') THEN 'partially_refunded' ELSE 'paid' END,
          version=version+1,updated_at=now() WHERE id=$1`,
        [r.order_id]
      );
    }
    await tx.query(
      `INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id,before_diff,after_diff)
       VALUES($1,$2,'refund.reject',$3,$4,$5,$6,$7)`,
      [id("audit"), actor, rid, reason.trim(), requestId, { status: "pending" }, { status: "rejected" }]
    );
    return notifyRefund(tx, done, requestId);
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
    const old = await tx.one(`SELECT * FROM refunds WHERE ${column}=$1 AND payment_id IS NOT NULL AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%' AND status<>'failed'
      AND (status<>'succeeded' OR $2) ORDER BY created_at DESC LIMIT 1`, [target, pass || row.payment_status==='refunded']);
    if (old) {
      await checkAdapter(tx, old);
      return refundView(old);
    }
    if (row.payment_status !== "paid" && (pass || row.payment_status !== "partially_refunded")) fail("ORDER_STATE_CONFLICT", "不可退款");
    const pay = await tx.one(`SELECT * FROM payments WHERE ${column}=$1 AND status='succeeded' FOR UPDATE`, [target]);
    require("./payment/shared").paymentInput(pay, adapter);
    const missingTrade = adapter.provider === "wechat_v3" && !pay.channel_trade_no?.trim();
    let review;
    if (pass) {
      const m = await tx.one("SELECT * FROM memberships WHERE purchase_id=$1 FOR UPDATE", [target]);
      review = missingTrade || m.status === "expired" || m.used_delivery_waiver || m.used_min_waiver || m.used_noodle_free ||
        !!await tx.one(`SELECT 1 FROM orders o JOIN channel_pricing p
          ON p.channel=o.channel AND p.revision=o.pricing_revision
          WHERE o.membership_id=$1 AND o.paid_at IS NOT NULL AND
          (o.delivery_fee_fen<p.delivery_fee_fen OR o.subtotal_fen<p.min_subtotal_fen
            OR o.noodle_service_fee_fen<p.noodle_service_fee_fen *
              (SELECT sum(noodle_paid_qty) FROM order_items WHERE order_id=o.id))
          UNION ALL SELECT 1 FROM entitlement_ledger WHERE membership_id=$1
          HAVING sum(CASE WHEN action='reserve' THEN quantity WHEN action IN ('release','consume') THEN -quantity ELSE 0 END)>0
            OR sum(CASE WHEN action='consume' THEN quantity WHEN action='restore' THEN -quantity ELSE 0 END)>0
          LIMIT 1`, [m.id]);
      const unpaid = await tx.many("SELECT id FROM orders WHERE membership_id=$1 AND payment_status='unpaid'", [m.id]);
      await lockReleaseBatch(tx, unpaid);
      for (const o of unpaid) {
        await close(tx, o.id, null, requestId);
      }
      if (review) {
        await tx.query("UPDATE memberships SET status='refund_pending',version=version+1 WHERE id=$1 AND status='active'", [m.id]);
        await tx.query("UPDATE membership_purchases SET payment_status='refund_pending',membership_status='refund_pending',version=version+1 WHERE id=$1", [target]);
      }
    } else {
      review = missingTrade || !!await tx.one("SELECT id FROM merchant_orders WHERE order_id=$1 AND kitchen_status<>'pending' LIMIT 1", [target]);
      if (review) await tx.query("UPDATE orders SET payment_status='refund_pending',version=version+1 WHERE id=$1", [target]);
    }
    const remaining = pass ? row.price_fen : row.total_fen - (await tx.one(`SELECT coalesce(sum(amount_fen),0)::int total
      FROM refunds WHERE order_id=$1 AND status='succeeded' AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%'`, [target])).total;
    const r = await tx.one(`INSERT INTO refunds(id,refund_no,${column},payment_id,amount_fen,reason,channel,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [id("rf"), id("R"), target, pay.id,
      remaining, reason || "顾客申请售后", pay.channel, review ? "pending" : "refund_pending"]);
    if (missingTrade) await auditMissingTrade(tx, r, requestId);
    const data = await notifyRefund(tx, r, requestId);
    return review ? data : finishRefund(tx, r, requestId);
  }

  return { consumeNoodleEntitlement: transition("consume"), releaseNoodleEntitlement: transition("release"),
    settle, lock, context, me, history, purchase, activate, post, apply, close, refund, approve, reject, retryExceptionRefund, syncRefund, currentRefund, dispatchRefund };
}

module.exports = { memberships };
