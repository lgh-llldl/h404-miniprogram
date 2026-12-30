"use strict";
const { randomUUID, createHash } = require("node:crypto");
const { fail } = require("../../mock/lib/quote");

async function record(tx, row, remote, result, refund = false) {
  const amount = remote?.amountFen;
  const values = [
    randomUUID(),
    row.id,
    row.amount_fen,
    Number.isInteger(amount) && amount >= 0 && amount <= 2147483647 ? amount : null,
    result === "missing_provider" ? "pending" : result,
  ];
  if (refund) {
    await tx.query(
      `INSERT INTO refund_reconciliations
    (id,refund_id,expected_amount_fen,reported_amount_fen,result) VALUES($1,$2,$3,$4,$5)`,
      values,
    );
    const code = remote?.status === "abnormal" ? "abnormal" : result;
    if (["abnormal", "amount_mismatch", "failed"].includes(code))
      await tx.query(`INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,
        aggregate_id,aggregate_version,request_id,payload,dedupe_key,status,created_at)
        VALUES(gen_random_uuid(),'refund.exception',1,'refund',$1,$2,$3,$4,$5,'pending',clock_timestamp())
        ON CONFLICT(dedupe_key) DO NOTHING`, [row.id, row.version, values[0], {
          refundId: row.id, paymentId: row.payment_id, orderId: row.order_id,
          membershipPurchaseId: row.membership_purchase_id, status: code, code
        }, ["refund.exception", row.id, code].join(":")]);
    return;
  }
  const digest = createHash("sha256")
    .update(JSON.stringify(remote ?? null))
    .digest("hex");
  await tx.query(
    `INSERT INTO payment_reconciliations
    (id,payment_id,expected_amount_fen,reported_amount_fen,result,channel,channel_trade_no,raw_callback_digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [...values, row.channel, remote?.channelTradeNo, digest],
  );
  if (["amount_mismatch", "forged", "late", "duplicate"].includes(result)) {
    const identity = createHash("sha256").update(JSON.stringify([
      remote?.channelTradeNo, remote?.amountFen, remote?.currency, remote?.result ?? remote?.status
    ])).digest("hex");
    await tx.query(`INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,
      aggregate_id,aggregate_version,request_id,payload,dedupe_key,status,created_at)
      VALUES(gen_random_uuid(),'payment.exception',1,'reconciliation',$1,1,$1,$2,$3,'pending',clock_timestamp())
      ON CONFLICT(dedupe_key) DO NOTHING`, [values[0], {
        paymentId: row.id, orderId: row.order_id, membershipPurchaseId: row.membership_purchase_id, status: result, code: result
      }, ["payment.exception", row.id, result, identity].join(":")]);
  }
}

const { paymentInput, refundTrade } = require("./shared");
function lifecycle(db, adapter, callback) {
  require("./shared").requireProvider(adapter);
  async function payment(id) {
    const row = await db.one("SELECT * FROM payments WHERE id=$1", [id]);
    if (!row) fail("NOT_FOUND", "支付单不存在", 404);
    return row;
  }
  async function reconcile(id, remote, refund = false) {
    return db.withTransaction(async (tx) => {
      const row = await tx.one(
        refund
          ? "SELECT r.*,p.channel AS payment_channel,p.payment_no,p.channel_trade_no FROM refunds r LEFT JOIN payments p ON p.id=r.payment_id WHERE r.id=$1 FOR UPDATE OF r"
          : "SELECT * FROM payments WHERE id=$1 FOR UPDATE",
        [id],
      );
      if (row && (!refund || row.payment_id || adapter.provider === "wechat_v3")) {
        if (refund && row.channel !== row.payment_channel) fail("ORDER_STATE_CONFLICT", "退款渠道不匹配", 409);
        paymentInput(row, adapter);
        if (refund) row.channel_trade_no = await refundTrade(tx, row, row.channel_trade_no);
      }
      const result = refund ? adapter.reconcileRefund(row, remote) : adapter.reconcile(row, remote);
      if (row) await record(tx, row, remote, result, refund);
      return result;
    });
  }
  async function queryOrder(id, receipt, requestId = randomUUID()) {
    require("./shared").requireOutsideTransaction(db, adapter);
    const row = await payment(id);
    const input = paymentInput(row, adapter);
    const report = receipt == null ? await adapter.queryOrder(input) : await adapter.verifyCallback(receipt);
    if (adapter.provider === "wechat_v3" ? report.paymentNo !== input.paymentNo : report.paymentId !== id)
      fail("ORDER_STATE_CONFLICT", "支付单不匹配");
    const status = report.result === "cancelled" ? "closed" : report.result;
    const result = await reconcile(id, { ...report, status });
    if (result === "amount_mismatch") fail("PAYMENT_AMOUNT_MISMATCH", "查单金额不符");
    if (report.result !== "pending") await callback(report, row.channel, requestId);
    return { result, status: (await payment(id)).status };
  }
  async function closeOrder(id, requestId = randomUUID()) {
    require("./shared").requireOutsideTransaction(db, adapter);
    const row = await payment(id);
    if (row.status === "succeeded") fail("ORDER_STATE_CONFLICT", "已支付");
    return callback(await adapter.closeOrder(paymentInput(row, adapter)), row.channel, requestId);
  }
  return { queryOrder, closeOrder, reconcile };
}
module.exports = { record, lifecycle };
