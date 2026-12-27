"use strict";
const crypto = require("node:crypto");
const { signature } = require("../../mock/lib/commerce");
const { fail } = require("../../mock/lib/quote");
const SESSION_MS = 300000;
const normalizeNullable = (x) => x ?? null;
function receiptFor(payment, result) {
  const receipt = {
    mock: true,
    paymentId: payment.paymentId ?? payment.id,
    orderId: normalizeNullable(payment.orderId ?? payment.order_id),
    membershipPurchaseId: normalizeNullable(payment.membershipPurchaseId ?? payment.membership_purchase_id),
    channel: payment.channel,
    channelTradeNo: payment.channelTradeNo ?? payment.channel_trade_no,
    amountFen: payment.amountFen ?? payment.amount_fen,
    currency: "CNY",
    timestamp: Date.now(),
    result,
  };
  return { ...receipt, signature: signature(receipt) };
}

function verifyReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  }
  if (
    typeof receipt.signature !== "string" ||
    !/^[a-f0-9]{64}$/.test(receipt.signature) ||
    !Number.isSafeInteger(receipt.timestamp) ||
    Math.abs(Date.now() - receipt.timestamp) > SESSION_MS
  ) {
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  }
  const expected = signature(receipt);
  if (!crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(receipt.signature, "hex"))) {
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  }
}

function mock() {
  return {
    async prepay(p) {
      return {
        paymentId: p.paymentId,
        payChannel: p.channel,
        amountFen: p.amountFen,
        mock: true,
        livePayment: false,
        mockSucceedPath: "/api/v1/mock/payments/" + p.paymentId + "/succeed",
      };
    },
    async verifyCallback(receipt) {
      verifyReceipt(receipt);
      if (receipt.mock !== true) fail("ORDER_STATE_CONFLICT", "模拟交易不匹配");
      return receipt;
    },
    async queryOrder(p) {
      return receiptFor(p, p.status === "closed" ? "cancelled" : p.status);
    },
    async closeOrder(p) {
      return receiptFor(p, "cancelled");
    },
    async refund(p) {
      require("./shared").guardRefund(p);
      return {
        status: "succeeded",
        amountFen: p.refundFen,
        channel: p.channel,
        paymentNo: p.paymentNo,
        refundNo: p.refundNo,
        channelRefundNo: "mock_" + p.refundNo,
      };
    },
  };
}
module.exports = { mock, receiptFor, verifyReceipt };
