"use strict";
const { fail } = require("../../mock/lib/quote");

function guardRefund({ amountFen, refundFen, refundedFen = 0 }) {
  if (
    ![amountFen, refundFen, refundedFen].every(Number.isSafeInteger) ||
    refundFen <= 0 ||
    refundedFen < 0 ||
    refundFen > amountFen - refundedFen
  )
    fail("REFUND_AMOUNT_INVALID", "退款金额超限");
}

function requireOutsideTransaction(db, adapter) {
  if (adapter.provider === "wechat_v3" && db.inTransaction?.())
    fail("ORDER_STATE_CONFLICT", "渠道调用不能嵌套在事务内");
}

function requireProvider(adapter) {
  if (!["mock", "wechat_v3"].includes(adapter?.provider))
    fail("ORDER_STATE_CONFLICT", "支付适配器不匹配", 409);
}

const sendDeadlineMs = 15000;
async function boundedSend(work) {
  const controller = new AbortController();
  const end = performance.now() + sendDeadlineMs;
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new DOMException("Send deadline", "TimeoutError"));
      }, sendDeadlineMs);
    });
    return await Promise.race([timeout, work({ end, signal: controller.signal })]);
  } catch (error) {
    if (error.name === "TimeoutError") fail("PROVIDER_TIMEOUT", "渠道发送超时", 502);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function paymentInput(row, adapter) {
  requireProvider(adapter);
  const provider = row?.payment_no?.startsWith("WXTEST") ? "wechat_v3" : "mock";
  if (!row?.payment_no || adapter.provider !== provider || (provider === "wechat_v3" && row.channel !== "wechat_mock"))
    fail("ORDER_STATE_CONFLICT", "支付适配器不匹配", 409);
  return {
    paymentId: row.id,
    paymentNo: row.payment_no,
    orderId: row.order_id,
    membershipPurchaseId: row.membership_purchase_id,
    amountFen: row.amount_fen,
    channel: row.channel,
    channelTradeNo: row.channel_trade_no,
    status: row.status,
    currency: row.currency,
  };
}

function exceptionMarker(r) {
  if (r.id.startsWith("exc:")) return r.id;
  return r.refund_no?.startsWith("exc:") ? r.refund_no : null;
}

async function refundTrade(db, r, originalTrade) {
  const marker = exceptionMarker(r);
  if (!marker) return originalTrade;
  const receipt = await db.one(`SELECT channel_trade_no FROM payment_reconciliations
    WHERE id=$1 AND payment_id=$2 AND channel=$3 AND reported_amount_fen=$4
      AND result IN ('late','duplicate')`, [marker.split(":")[1], r.payment_id, r.channel, r.amount_fen]);
  return receipt?.channel_trade_no;
}

function sameRefund(row, remote) {
  if (row.payment_no?.startsWith("WXTEST") &&
      (!row.channel_trade_no?.trim() || remote.channelTradeNo !== row.channel_trade_no)) return false;
  return Boolean(row.refund_no && row.payment_no && row.channel_refund_no &&
    remote.channelRefundNo === row.channel_refund_no && remote.refundNo === row.refund_no &&
    remote.paymentNo === row.payment_no && remote.channel === row.channel &&
    remote.amountFen === row.amount_fen);
}

function reconcileRefund(row, remote) {
  if (!row) return "missing_local";
  if (!remote) return "missing_provider";
  if (remote.amountFen !== row.amount_fen) return "amount_mismatch";
  const status = row.status === "refund_pending" ? "processing" : row.status;
  if (!sameRefund(row, remote) || remote.status !== status) return "failed";
  if (row.status === "failed") return "failed";
  return row.status === "succeeded" ? "matched" : "pending";
}

function exceptionSuccessor(rid) {
  const suffix = require("node:crypto").createHash("sha256").update(rid).digest("hex").slice(0, 24);
  return "exc:" + rid.split(":")[1] + ":" + suffix;
}

module.exports = { exceptionMarker, requireProvider, boundedSend, sendDeadlineMs, refundTrade, exceptionSuccessor, sameRefund, requireOutsideTransaction, guardRefund, paymentInput, reconcileRefund };
