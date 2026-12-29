"use strict";

const crypto = require("node:crypto");
const { plans } = require("../../../data/vip-config");
const { calculate, fail } = require("./quote");

// Isolated simulator only. A restart invalidates every outstanding simulated receipt.
const secret = process.env.H404_MOCK_SIGNING_KEY || crypto.randomBytes(32);
function signature(receipt) {
  const fields = ["mock", "channel", "paymentId", "orderId", "membershipPurchaseId",
    "channelTradeNo", "amountFen", "currency", "result", "timestamp"];
  return crypto.createHmac("sha256", secret).update(JSON.stringify(fields.map(k => receipt[k] ?? null))).digest("hex");
}

const SESSION_MS = 5 * 60000;
const iso = ms => new Date(ms).toISOString();
function commerce(state, { id, emit, releasePaidOrder, refundDelivery, requestId }) {
  function event(eventType, aggregateType, aggregateId, aggregateVersion, data) {
    emit({ eventId: id("evt"), eventType, aggregateType, aggregateId, aggregateVersion, requestId, data });
  }

  function current(userId, channel) {
    return [...state.memberships.values()].find(m => m.userId === userId && m.channel === channel &&
      m.status === "active" && Date.parse(m.startAt) <= Date.now() && Date.now() < Date.parse(m.expiresAt));
  }

  function remaining(m) {
    if (!m || m.status !== "active" || Date.now() >= Date.parse(m.expiresAt)) return 0;
    const l = state.entitlements.get(m.membershipId);
    return l ? l.granted - l.reserved - l.consumed : 0;
  }

  function record(m, action, order, quantity = 0) {
    const entry = {
      action, orderId: order?.orderId, quantity, occurredAt: iso(Date.now()),
      deliverySavingFen: order?.deliverySavingFen, minimumWaived: order && order.subtotalFen < plans[m.channel].minSubtotalFen
    };
    m.usage.push(entry);
    event("entitlement.updated", "membership", m.membershipId, ++m.version, {
      membershipId: m.membershipId, userId: m.userId, remainingFreeUses: remaining(m), ...entry
    });
  }

  // A paid reservation reduces availability immediately. Only a prepared cup is consumed.
  function noodles(order, action) {
    const qty = order.noodleFreeQty;
    if (!qty || !order.membershipId) return;
    const m = state.memberships.get(order.membershipId);
    const l = state.entitlements.get(m.membershipId);
    if (action === "reserve") {
      if (order.noodleState) return;
      if (remaining(m) < qty) fail("ENTITLEMENT_CHANGED", "泡面免费额度已变化");
      l.reserved += qty;
    } else {
      if (order.noodleState !== "reserve") return;
      l.reserved -= qty;
      if (action === "consume") l.consumed += qty;
    }
    order.noodleState = action;
    record(m, action, order, qty);
  }

  function close(target, reason) {
    if (!target || target.paymentStatus !== "unpaid") return;
    const order = state.orders.get(target.orderId);
    const purchase = state.membershipPurchases.get(target.membershipPurchaseId || target.purchaseId);
    if (order) {
      noodles(order, "release");
      order.paymentStatus = "closed";
      order.fulfillmentStatus = "cancelled";
    }
    if (purchase) purchase.paymentStatus = "closed";
    const payment = state.payments.get(target.paymentId);
    if (payment) payment.status = reason === "failed" ? "failed" : "closed";
  }

  function expire() {
    const now = Date.now();
    for (const m of state.memberships.values()) {
      if (m.status !== "active" || now < Date.parse(m.expiresAt)) continue;
      m.status = "expired";
      state.membershipPurchases.get(m.purchaseId).membershipStatus = "expired";
      record(m, "expire");
    }
    for (const list of [state.orders, state.membershipPurchases]) {
      for (const target of list.values()) {
        if (target.paymentStatus === "unpaid" && now >= target.deadline) close(target, "timeout");
      }
    }
  }

  function me(userId) {
    return { serverTime: iso(Date.now()), account: userId, items: Object.values(plans).map(p => {
      const m = current(userId, p.channel);
      const pending = [...state.membershipPurchases.values()].find(x => x.userId === userId && x.channel === p.channel &&
        ["unpaid", "refund_pending"].includes(x.paymentStatus));
      return {
        channel: p.channel, passId: p.passId, active: !!m, status: m?.status || pending?.membershipStatus || "inactive",
        membershipId: m?.membershipId || null, startAt: m?.startAt || null, expiresAt: m?.expiresAt || null,
        remainingDays: m ? Math.ceil((Date.parse(m.expiresAt) - Date.now()) / 86400000) : 0,
        remainingFreeNoodleUses: remaining(m)
      };
    }) };
  }

  function quote(userId, input) {
    for (const [key, q] of state.quotes) {
      if (Date.parse(q.expiresAt) + SESSION_MS <= Date.now()) state.quotes.delete(key);
    }
    const m = current(userId, input.channel);
    const pricing = calculate(state, userId, input, m, remaining(m));
    if (pricing.shortfallFen && input.preview !== true) {
      const { shortfallFen, subtotalFen, minimumSubtotalFen } = pricing;
      throw Object.assign(new Error("未达起送金额"), {
        code: "MIN_SUBTOTAL_NOT_MET", status: 400, data: { shortfallFen, subtotalFen, minimumSubtotalFen }
      });
    }
    const quoteId = id("q");
    const expiresAt = iso(Date.now() + SESSION_MS);
    state.quotes.set(quoteId, { pricing, input, expiresAt });
    const { userId: owner, membershipId, ...view } = pricing;
    return { ...view, quoteId, expiresAt };
  }

  function purchase(userId, body, orderId) {
    const { channel, passId } = body;
    if (typeof channel !== "string" || !Object.hasOwn(plans, channel) || (passId && passId !== plans[channel].passId)) {
      fail("CHANNEL_MISMATCH", "月卡与业务不符", 400);
    }
    if (body.agreed !== true) fail("AGREEMENT_REQUIRED", "请先阅读并同意会员服务协议", 400);
    if (current(userId, channel)) fail("MEMBER_ALREADY_ACTIVE", "有效期内禁止重复购买");
    const busy = [...state.membershipPurchases.values()].some(p => p.userId === userId && p.channel === channel &&
      ["unpaid", "refund_pending"].includes(p.paymentStatus));
    if (busy) fail("PAYMENT_PENDING", "同一月卡已有待付款或售后申请");
    const plan = plans[channel];
    const p = {
      purchaseId: id("mp"), purchaseNo: id("M"), userId, channel, orderId, passId: plan.passId,
      planId: plan.planId, priceFen: plan.priceFen, durationSeconds: plan.durationSeconds,
      freeUses: plan.noodleFreeUsesPerPeriod || 0, paymentStatus: "unpaid", membershipStatus: "pending_payment",
      createdAt: iso(Date.now()), deadline: Date.now() + SESSION_MS, mockBilling: true
    };
    state.membershipPurchases.set(p.purchaseId, p);
    return p;
  }

  function createOrder(userId, body) {
    require("./remarks").validateRemark(body.remark, fail);
    const q = state.quotes.get(body.quoteId);
    if (!q || q.pricing.userId !== userId) fail("NOT_FOUND", "报价不存在", 404);
    if (Date.parse(q.expiresAt) <= Date.now()) fail("QUOTE_EXPIRED", "报价已过期，请重新确认");
    if (q.orderId) fail("ORDER_STATE_CONFLICT", "该报价已提交");
    const m = current(userId, q.input.channel);
    const fresh = calculate(state, userId, { ...q.input, preview: true }, m, remaining(m));
    if (fresh.noodleFreeQty !== q.pricing.noodleFreeQty) fail("ENTITLEMENT_CHANGED", "泡面额度变化，请重新确认");
    if (JSON.stringify(fresh) !== JSON.stringify(q.pricing)) fail("QUOTE_CHANGED", "报价已变更，请重新确认");
    if (!fresh.eligible) fail("MIN_SUBTOTAL_NOT_MET", "未达起送金额", 400);
    const order = {
      addressSnapshot: { buildingId: "building_demo_001", buildingHint: "1号楼", roomNo: "312", bedLabel: "上铺A" },
      ...fresh, quoteId: body.quoteId, orderId: id("ord"), orderNo: id("H"), customerId: userId,
      paymentStatus: "unpaid", fulfillmentStatus: "pending_payment", remark: body.remark || "",
      version: 1, createdAt: iso(Date.now()), deadline: Math.min(Date.now() + SESSION_MS, m ? Date.parse(m.expiresAt) : Infinity)
    };
    if (fresh.buyPass) {
      order.membershipPurchaseId = purchase(userId, { ...fresh, agreed: body.agreed }, order.orderId).purchaseId;
    }
    noodles(order, "reserve");
    Object.assign(order, require("./display").memory(state.dailyCounters, fresh.channel));
    state.orders.set(order.orderId, order);
    q.orderId = order.orderId;
    return { ...require("./display").fields(order), orderId: order.orderId, membershipPurchaseId: order.membershipPurchaseId, paymentStatus: "unpaid",
      totalFen: order.totalFen, passFen: order.passFen, goodsTotalFen: order.goodsTotalFen };
  }

  function targetOf(userId, targetId, standalone) {
    const target = (standalone ? state.membershipPurchases : state.orders).get(targetId);
    if (!target || target.userId !== userId) fail("NOT_FOUND", "订单不存在", 404);
    return target;
  }

  function prepare(userId, targetId, standalone, payChannel) {
    const target = targetOf(userId, targetId, standalone);
    if (target.paymentStatus !== "unpaid" || (standalone && target.orderId)) fail("ORDER_STATE_CONFLICT", "订单不可单独支付");
    if (!["wechat_mock", "alipay_mock"].includes(payChannel)) fail("VALIDATION_ERROR", "仅支持模拟支付", 400);
    let payment = state.payments.get(target.paymentId);
    if (payment && payment.channel !== payChannel) fail("PAYMENT_PENDING", "请先结束上一笔模拟付款");
    if (!payment) {
      payment = {
        paymentId: id("pay"), userId, channel: payChannel, status: "pending", mock: true,
        orderId: target.orderId, membershipPurchaseId: target.membershipPurchaseId || target.purchaseId,
        amountFen: standalone ? target.priceFen : target.totalFen, refundedFen: 0, channelTradeNo: id("trade")
      };
      target.paymentId = payment.paymentId;
      if (payment.membershipPurchaseId) state.membershipPurchases.get(payment.membershipPurchaseId).paymentId = payment.paymentId;
      state.payments.set(payment.paymentId, payment);
    }
    return { paymentId: payment.paymentId, payChannel, amountFen: payment.amountFen, mock: true,
      livePayment: false, mockSucceedPath: "/api/v1/mock/payments/" + payment.paymentId + "/succeed" };
  }

  function activate(p, payment) {
    const m = {
      membershipId: id("mem"), userId: p.userId, channel: p.channel, purchaseId: p.purchaseId,
      status: "active", startAt: payment.paidAt, expiresAt: iso(Date.parse(payment.paidAt) + p.durationSeconds * 1000),
      version: 1, usage: []
    };
    Object.assign(p, { paymentStatus: "paid", membershipStatus: "active", membershipId: m.membershipId,
      paidAt: m.startAt, expiresAt: m.expiresAt });
    state.memberships.set(m.membershipId, m);
    event("membership.activated", "membership", m.membershipId, 1, {
      membershipId: m.membershipId, membershipPurchaseId: p.purchaseId, paymentId: payment.paymentId,
      passId: p.passId, userId: m.userId, channel: m.channel, startAt: m.startAt, expiresAt: m.expiresAt,
      priceFen: p.priceFen, mock: true
    });
    if (p.freeUses) {
      state.entitlements.set(m.membershipId, { granted: p.freeUses, reserved: 0, consumed: 0 });
      record(m, "grant", null, p.freeUses);
    }
    return m;
  }

  function receiptFor(payment, result) {
    const { paymentId, orderId, membershipPurchaseId, channel, channelTradeNo, amountFen } = payment;
    const r = { mock: true, paymentId, orderId, membershipPurchaseId, channel, channelTradeNo, amountFen,
      currency: "CNY", timestamp: Date.now(), result };
    return { ...r, signature: signature(r) };
  }

  function callback(r, channel) {
    if (typeof r.signature !== "string" || !/^[a-f0-9]{64}$/.test(r.signature) || !crypto.timingSafeEqual(Buffer.from(signature(r)), Buffer.from(r.signature)) ||
        !Number.isSafeInteger(r.timestamp) || Math.abs(Date.now() - r.timestamp) > SESSION_MS) {
      fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
    }
    const pay = state.payments.get(r.paymentId);
    if (!pay) fail("NOT_FOUND", "支付单不存在", 404);
    const order = state.orders.get(pay.orderId);
    const p = state.membershipPurchases.get(pay.membershipPurchaseId);
    if (r.mock !== true || r.channel !== channel || pay.channel !== channel || r.currency !== "CNY" ||
        (r.orderId ?? undefined) !== pay.orderId || (r.membershipPurchaseId ?? undefined) !== pay.membershipPurchaseId ||
        !r.channelTradeNo || typeof r.channelTradeNo !== "string" || (!order && !p) ||
        (order && order.paymentId !== pay.paymentId) || (p && p.paymentId !== pay.paymentId)) {
      fail("ORDER_STATE_CONFLICT", "交易信息不匹配");
    }
    if (r.amountFen !== pay.amountFen || pay.amountFen !== (order?.goodsTotalFen || 0) + (p?.priceFen || 0)) {
      fail("PAYMENT_AMOUNT_MISMATCH", "回调金额不符");
    }
    const response = { paymentId: pay.paymentId, orderId: pay.orderId, membershipPurchaseId: pay.membershipPurchaseId,
      amountFen: pay.amountFen, mock: true };
    if (pay.status === "succeeded" && r.channelTradeNo === pay.channelTradeNo) {
      return { ...response, status: pay.status, duplicated: true, deliveryCode: order?.deliveryCode };
    }
    if (r.result === "failed" || r.result === "cancelled") {
      if (pay.status === "pending" && r.channelTradeNo === pay.channelTradeNo) close(order || p, r.result);
      return { ...response, status: pay.status };
    }
    if (r.result !== "succeeded") fail("VALIDATION_ERROR", "模拟回调状态无效", 400);
    if ([...state.payments.values()].some(other => other !== pay && other.channelTradeNo === r.channelTradeNo)) {
      fail("ORDER_STATE_CONFLICT", "渠道流水已关联其他支付");
    }
    const prior = [...state.refunds.values()].find(x => x.tradeNo === r.channelTradeNo);
    if (prior) {
      if (prior.paymentId !== pay.paymentId) fail("ORDER_STATE_CONFLICT", "渠道流水已关联其他支付");
      return { ...response, status: prior.status === "succeeded" ? "refunded" : "refund_pending", duplicated: true };
    }
    const active = current(pay.userId, (order || p).channel);
    if (pay.status !== "pending" || (p && active) || (order?.membershipId && order.membershipId !== active?.membershipId)) {
      close(order || p, "conflict");
      createRefund(pay, { tradeNo: r.channelTradeNo, amountFen: pay.amountFen, reason: "迟到或重复支付核对" });
      return { ...response, status: "refund_pending" };
    }
    try {
      return settle(pay, r, order, p, active, response);
    } catch (err) {
      // Carry only a verified receipt across rollback. The caller reconciles on the restored state.
      err.verified = { paymentId: pay.paymentId, tradeNo: r.channelTradeNo };
      throw err;
    }
  }

  function compensate({ paymentId, tradeNo }) {
    const pay = state.payments.get(paymentId);
    close(state.orders.get(pay.orderId) || state.membershipPurchases.get(pay.membershipPurchaseId), "conflict");
    const refund = createRefund(pay, { tradeNo, amountFen: pay.amountFen, reason: "已验付款，放行失败" });
    event("payment.exception", "payment", paymentId, 1, { code: "RELEASE_FAILED", refundId: refund.refundId, mock: true });
    return { status: "refund_pending", paymentId, refundId: refund.refundId, mock: true };
  }

  function settle(pay, r, order, p, active, response) {
    Object.assign(pay, { status: "succeeded", channelTradeNo: r.channelTradeNo, paidAt: iso(Date.now()) });
    event("payment.succeeded", order ? "order" : "membership_purchase", pay.orderId || p.purchaseId, 2, {
      ...response, channel: (order || p).channel, payChannel: pay.channel,
      goodsTotalFen: order?.goodsTotalFen || 0, passFen: p?.priceFen || 0
    });
    const membership = p ? activate(p, pay) : order.membershipId ? active : null;
    if (order) {
      if (membership) {
        order.membershipId = membership.membershipId;
        order.memberActive = true;
        noodles(order, "reserve");
        record(membership, "apply", order);
      }
      releasePaidOrder(order, pay, requestId);
    }
    return { ...response, status: "succeeded", duplicated: false, membership, deliveryCode: order?.deliveryCode };
  }

  function simulate(userId, paymentId, result) {
    const payment = state.payments.get(paymentId);
    if (!payment || payment.userId !== userId) fail("NOT_FOUND", "支付单不存在", 404);
    if (result === "pending") {
      const order = state.orders.get(payment.orderId);
      return { paymentId, status: payment.status, amountFen: payment.amountFen, mock: true,
        orderId: payment.orderId, membershipPurchaseId: payment.membershipPurchaseId, deliveryCode: order?.deliveryCode };
    }
    return callback(receiptFor(payment, result), payment.channel);
  }

  function refundEvent(r, version) {
    event("refund.updated", "refund", r.refundId, version, {
      refundId: r.refundId, paymentId: r.paymentId, orderId: r.orderId, membershipPurchaseId: r.membershipPurchaseId,
      amountFen: r.amountFen, status: r.status, review: !!r.review, mock: true
    });
  }

  function createRefund(pay, details) {
    const r = { refundId: id("rf"), paymentId: pay.paymentId, channel: pay.channel, mock: true,
      status: details.review ? "pending_review" : "refund_pending", ...details };
    state.refunds.set(r.refundId, r);
    refundEvent(r, 1);
    return r;
  }

  function cancelGoods(order) {
    for (const row of state.merchantOrders.values()) {
      if (row.orderId === order.orderId && row.kitchenStatus !== "ready") row.kitchenStatus = "cancelled";
    }
    for (const task of state.tasks.values()) {
      if (task.orderId === order.orderId) refundDelivery(task);
    }
    noodles(order, "release");
    if (order.fulfillmentStatus !== "delivered") order.fulfillmentStatus = "cancelled";
    event("order.cancelled", "order", order.orderId, ++order.version, { orderId: order.orderId, mockRefund: true });
  }

  function refund(userId, targetId, standalone, reason, onlyClose) {
    const target = targetOf(userId, targetId, standalone);
    if (target.paymentStatus === "unpaid") {
      close(target, "cancelled");
      return { paymentStatus: "closed" };
    }
    if (onlyClose) fail("ORDER_STATE_CONFLICT", "支付状态已更新，请核对订单");
    if (target.refundId) return state.refunds.get(target.refundId);
    if (target.paymentStatus !== "paid") fail("ORDER_STATE_CONFLICT", "订单不可退款");
    const pay = state.payments.get(target.paymentId);
    let details;
    if (standalone) {
      const m = state.memberships.get(target.membershipId);
      const review = m.usage.some(u => u.action === "apply" || u.action === "consume");
      for (const o of state.orders.values()) {
        if (o.membershipId === m.membershipId && o.paymentStatus === "unpaid") close(o, "cancelled");
      }
      m.status = target.membershipStatus = "refund_pending";
      details = { membershipPurchaseId: targetId, amountFen: target.priceFen, review };
    } else {
      const review = [...state.merchantOrders.values()].some(row => row.orderId === targetId &&
        ["accepted", "preparing", "ready"].includes(row.kitchenStatus));
      if (!review) cancelGoods(target);
      details = { orderId: targetId, amountFen: target.goodsTotalFen, review };
    }
    const r = createRefund(pay, { ...details, reason: reason || "顾客申请售后" });
    target.paymentStatus = "refund_pending";
    target.refundId = r.refundId;
    return r;
  }

  function approve(refundId, actor, reason) {
    const r = state.refunds.get(refundId);
    if (!r) fail("NOT_FOUND", "退款单不存在", 404);
    if (r.status === "succeeded") return r;
    if (r.review && (typeof reason !== "string" || !reason.trim())) fail("VALIDATION_ERROR", "人工审核须注明原因", 400);
    const pay = state.payments.get(r.paymentId);
    // Duplicate trades have an independent reconciliation balance, never charge the original again.
    if (!r.tradeNo) {
      if (pay.refundedFen + r.amountFen > pay.amountFen) fail("ORDER_STATE_CONFLICT", "超过原实付金额");
      const target = state.orders.get(r.orderId) || state.membershipPurchases.get(r.membershipPurchaseId);
      if (r.membershipPurchaseId) {
        const m = state.memberships.get(target.membershipId);
        if (state.entitlements.get(m.membershipId)?.reserved) fail("ORDER_STATE_CONFLICT", "请先核实在途泡面服务");
        m.status = target.membershipStatus = "refunded";
        record(m, "revoke");
      } else if (r.review) {
        cancelGoods(target);
      }
      target.paymentStatus = "refunded";
      pay.refundedFen += r.amountFen;
      pay.refundStatus = pay.refundedFen === pay.amountFen ? "refunded" : "partially_refunded";
    }
    Object.assign(r, { status: "succeeded", approvedBy: actor, approvalReason: reason, approvedAt: iso(Date.now()) });
    refundEvent(r, 2);
    return r;
  }

  function history(userId, limit, offset) {
    const rows = [...state.membershipPurchases.values()].reverse().filter(p => !userId || p.userId === userId);
    const items = rows.slice(offset, offset + limit).map(p => {
      const pay = state.payments.get(p.paymentId);
      const m = state.memberships.get(p.membershipId);
      return {
        ...p, remainingFreeNoodleUses: remaining(m), usage: m?.usage || [],
        payChannel: pay?.channel, amountFen: pay?.amountFen, refundedFen: pay?.refundedFen, refundStatus: pay?.refundStatus
      };
    });
    return { items, total: rows.length };
  }

  return { me, expire, quote, purchase, createOrder, prepare, simulate, callback, compensate, noodles, refund, approve, history };
}

module.exports = { commerce, signature };
