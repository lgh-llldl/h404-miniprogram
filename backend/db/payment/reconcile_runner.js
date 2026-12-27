"use strict";

/** Deterministic payment/funds reconciliation runner for C03 readiness. Read-only. */
async function runReconciliation(db, { limit = 200 } = {}) {
  if (!db || typeof db.many !== "function") throw new Error("RECONCILE_DB_REQUIRED");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) throw new Error("INVALID_RECONCILE_LIMIT");
  const findings = [];
  async function collect(code, sql, params = []) {
    const rows = await db.many(sql, params);
    for (const row of rows) findings.push({ code, ...row });
  }

  await collect("ORDER_PAYMENT_MISMATCH",
    "SELECT p.id AS payment_id, p.order_id, p.amount_fen AS payment_fen, o.total_fen, o.payment_status FROM payments p JOIN orders o ON o.id = p.order_id LEFT JOIN membership_purchases mp ON mp.id=p.membership_purchase_id WHERE p.status = 'succeeded' AND (o.payment_status NOT IN ('paid','partially_refunded','refunded') OR o.total_fen::bigint + coalesce(mp.price_fen,0) <> p.amount_fen) ORDER BY p.id LIMIT $1",
    [limit]);

  await collect("PAID_ORDER_WITHOUT_PAYMENT",
    "SELECT o.id AS order_id, o.total_fen, o.payment_status FROM orders o WHERE o.payment_status IN ('paid','partially_refunded') AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'succeeded') ORDER BY o.id LIMIT $1",
    [limit]);

  await collect("MEMBERSHIP_PAYMENT_MISMATCH",
    "SELECT p.id AS payment_id, p.membership_purchase_id, mp.payment_status, mp.membership_status FROM payments p JOIN membership_purchases mp ON mp.id = p.membership_purchase_id WHERE p.status = 'succeeded' AND (mp.payment_status NOT IN ('paid','refunded','partially_refunded') OR (p.order_id IS NULL AND mp.price_fen<>p.amount_fen)) ORDER BY p.id LIMIT $1",
    [limit]);

  await collect("ACTIVE_MEMBERSHIP_WITHOUT_PAYMENT",
    "SELECT m.id AS membership_id, m.channel, m.status, m.purchase_id FROM memberships m WHERE m.status = 'active' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.membership_purchase_id = m.purchase_id AND p.status = 'succeeded') ORDER BY m.id LIMIT $1",
    [limit]);

  await collect("EXCEPTION_WITHOUT_REFUND",
    "SELECT r.id AS reconciliation_id, r.payment_id, r.result, r.reported_amount_fen FROM payment_reconciliations r WHERE r.result IN ('late','duplicate') AND NOT EXISTS (SELECT 1 FROM refunds f WHERE f.payment_id = r.payment_id AND f.status IN ('refund_pending','succeeded','pending') AND f.amount_fen = r.expected_amount_fen) ORDER BY r.id LIMIT $1",
    [limit]);

  await collect("AMOUNT_MISMATCH_RECONCILIATION",
    "SELECT id AS reconciliation_id, payment_id, expected_amount_fen, reported_amount_fen, result FROM payment_reconciliations WHERE result = 'amount_mismatch' ORDER BY id LIMIT $1",
    [limit]);

  await collect("ORPHAN_PAYMENT",
    "SELECT id AS payment_id, amount_fen, status FROM payments WHERE order_id IS NULL AND membership_purchase_id IS NULL ORDER BY id LIMIT $1",
    [limit]);

  await collect("REFUND_WITHOUT_SUCCEEDED_PAYMENT",
    "SELECT f.id AS refund_id, f.payment_id, f.amount_fen, f.status, p.status AS payment_status FROM refunds f LEFT JOIN payments p ON p.id = f.payment_id WHERE f.status = 'succeeded' AND (p.id IS NULL OR p.status <> 'succeeded') AND f.payment_id IS NOT NULL ORDER BY f.id LIMIT $1",
    [limit]);

  await collect("REFUND_EXCEEDS_PAYMENT",
    `SELECT p.id AS payment_id,p.amount_fen,sum(f.amount_fen) AS refunded_fen
     FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE f.status='succeeded'
     GROUP BY p.id,p.amount_fen HAVING sum(f.amount_fen)>p.amount_fen ORDER BY p.id LIMIT $1`, [limit]);

  await collect("CALLBACK_REDACTION_LEAK",
    "SELECT id AS audit_id, payment_id, provider, callback_id FROM payment_callback_audits WHERE redacted_payload::text ~* '(BEGIN (RSA )?PRIVATE KEY|api_v3_key|\"password\"\\s*:)' OR (redacted_payload ? 'signature' AND redacted_payload->>'signature' IS DISTINCT FROM '[REDACTED]') OR (redacted_payload ? 'sign' AND redacted_payload->>'sign' IS DISTINCT FROM '[REDACTED]') ORDER BY id LIMIT $1",
    [limit]);

  await collect("NEGATIVE_AMOUNT",
    "SELECT 'payment' AS kind, id, amount_fen FROM payments WHERE amount_fen < 0 UNION ALL SELECT 'refund', id, amount_fen FROM refunds WHERE amount_fen < 0 ORDER BY 1, 2 LIMIT $1",
    [limit]);

  return {
    ok: findings.length === 0,
    checkedAt: new Date().toISOString(),
    findingCount: findings.length,
    findings: findings.slice(0, limit),
  };
}

module.exports = { runReconciliation };
