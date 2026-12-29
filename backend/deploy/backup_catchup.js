"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { verifySource } = require("./backup");

function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const buf = Buffer.alloc(65536);
  const fd = fs.openSync(file, "r");
  try {
    let n;
    while ((n = fs.readSync(fd, buf)) > 0) hash.update(buf.subarray(0, n));
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

// Create an exportable digest record intended for independent off-site custody
// (e.g., KMS/WORM/object storage in a separate trust domain).
// Note: Storing this record in a second local directory on the same machine is NOT off-site custody.
function createDigestRecord(dumpFile, sourceInfo) {
  const name = path.basename(dumpFile);
  return {
    version: 1,
    file: name,
    database: sourceInfo.database,
    schema: sourceInfo.schema || "public",
    dumpSha256: sha256File(dumpFile),
    manifestSha256: sha256File(dumpFile + ".manifest.json"),
    recordedAt: new Date().toISOString(),
  };
}

function verifyIndependentDigest(dumpFile, sourceInfo, expectedRecord) {
  verifySource(dumpFile, sourceInfo);
  if (!expectedRecord || typeof expectedRecord !== "object") {
    throw new Error("INDEPENDENT_DIGEST_REQUIRED");
  }
  const name = path.basename(dumpFile);
  if (
    expectedRecord.file !== name ||
    expectedRecord.database !== sourceInfo.database ||
    expectedRecord.schema !== (sourceInfo.schema || "public")
  ) {
    throw new Error("INDEPENDENT_DIGEST_SOURCE_MISMATCH");
  }
  const actualDump = sha256File(dumpFile);
  const actualManifest = sha256File(dumpFile + ".manifest.json");
  if (
    expectedRecord.dumpSha256 !== actualDump ||
    expectedRecord.manifestSha256 !== actualManifest
  ) {
    throw new Error("INDEPENDENT_DIGEST_MISMATCH");
  }
  return { ok: true, file: name, dumpSha256: actualDump, manifestSha256: actualManifest };
}

// Capture order-level state across payments, refunds, entitlements, settlements, and unfinished tasks.
async function captureOrderSnapshot(pool) {
  const [orders, payments, refunds, memberships, settlements, unfinishedTasks] = await Promise.all([
    pool.query(
      `SELECT id, customer_id, channel, payment_status, fulfillment_status, total_fen, updated_at
         FROM orders ORDER BY id`
    ),
    pool.query(
      `SELECT id, order_id, membership_purchase_id, channel, amount_fen, status, channel_trade_no, paid_at
         FROM payments ORDER BY id`
    ),
    pool.query(
      `SELECT id, order_id, membership_purchase_id, payment_id, amount_fen, status, reason
         FROM refunds ORDER BY id`
    ),
    pool.query(
      `SELECT id, user_id, channel, status, start_at, expires_at, used_noodle_free
         FROM memberships ORDER BY id`
    ),
    pool.query(
      `SELECT id, settlement_key, entry_type, counterparty_type, counterparty_id, business_ref_type, business_ref_id, amount_fen, status
         FROM settlement_entries ORDER BY settlement_key`
    ),
    pool.query(
      `SELECT id, order_id, trip_id, runner_id, channel, status
         FROM delivery_tasks
        WHERE status IN ('unassigned', 'assigned', 'picked_up', 'delivering', 'exception')
        ORDER BY id`
    ),
  ]);
  return {
    orders: orders.rows,
    payments: payments.rows,
    refunds: refunds.rows,
    memberships: memberships.rows,
    settlements: settlements.rows,
    unfinishedTasks: unfinishedTasks.rows,
  };
}

// Compute order-level diff between restored (T0) and authoritative post-T0 (T1) snapshots.
function diffOrderSnapshots(restored, authoritative) {
  const byKey = (rows, keyFn) => new Map(rows.map((r) => [keyFn(r), r]));
  const diffSet = (rRows, aRows, keyFn, cmpFields) => {
    const rMap = byKey(rRows, keyFn);
    const missing = [];
    const drifted = [];
    for (const a of aRows) {
      const k = keyFn(a);
      const r = rMap.get(k);
      if (!r) {
        missing.push(a);
      } else if (cmpFields.some((f) => String(r[f] ?? "") !== String(a[f] ?? ""))) {
        drifted.push({ key: k, restored: r, authoritative: a });
      }
    }
    return { missing, drifted };
  };
  return {
    orders: diffSet(restored.orders, authoritative.orders, (r) => r.id, ["payment_status", "fulfillment_status", "total_fen"]),
    payments: diffSet(restored.payments, authoritative.payments, (r) => r.id, ["status", "amount_fen", "channel_trade_no"]),
    refunds: diffSet(restored.refunds, authoritative.refunds, (r) => r.id, ["status", "amount_fen"]),
    memberships: diffSet(restored.memberships, authoritative.memberships, (r) => r.id, ["status", "used_noodle_free"]),
    settlements: diffSet(restored.settlements, authoritative.settlements, (r) => r.settlement_key, ["amount_fen", "status"]),
    unfinishedTasks: diffSet(restored.unfinishedTasks, authoritative.unfinishedTasks, (r) => r.id, ["status", "runner_id", "trip_id"]),
  };
}

// Replay authoritative post-recovery-point actions idempotently onto the restored DB,
// then verify exact order-level parity across payments, refunds, entitlements, settlements, and unfinished tasks.
async function catchUpAndReconcile(restoredPool, authoritativeSnapshot, replayPostRecoveryFn) {
  const before = await captureOrderSnapshot(restoredPool);
  const beforeDiff = diffOrderSnapshots(before, authoritativeSnapshot);
  if (typeof replayPostRecoveryFn === "function") {
    await replayPostRecoveryFn(restoredPool, beforeDiff);
  }
  const after = await captureOrderSnapshot(restoredPool);
  const afterDiff = diffOrderSnapshots(after, authoritativeSnapshot);
  const remainingGaps = Object.values(afterDiff).reduce(
    (sum, d) => sum + d.missing.length + d.drifted.length,
    0
  );
  return {
    ok: remainingGaps === 0,
    beforeDiffCounts: Object.fromEntries(
      Object.entries(beforeDiff).map(([k, v]) => [k, { missing: v.missing.length, drifted: v.drifted.length }])
    ),
    afterDiffCounts: Object.fromEntries(
      Object.entries(afterDiff).map(([k, v]) => [k, { missing: v.missing.length, drifted: v.drifted.length }])
    ),
    remainingGaps,
  };
}

module.exports = {
  sha256File,
  createDigestRecord,
  verifyIndependentDigest,
  captureOrderSnapshot,
  diffOrderSnapshots,
  catchUpAndReconcile,
};
