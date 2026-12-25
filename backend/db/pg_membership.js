"use strict";

const { plans } = require("../../data/vip-config");
const { fail } = require("../mock/lib/quote");

const SESSION_MS = 5 * 60000;
const DURATION_MS = 2592000 * 1000;

function iso(value) {
  return new Date(value).toISOString();
}

function remainingFromLedger(row) {
  return Number(row && row.available != null ? row.available : 0);
}

async function ledgerBalance(tx, membershipId) {
  const row = await tx.one(
    `SELECT
       COALESCE(sum(CASE WHEN action IN ('grant','release','restore') THEN quantity
                         WHEN action IN ('reserve','expire') THEN -quantity ELSE 0 END), 0)::int AS available,
       COALESCE(sum(CASE WHEN action = 'reserve' THEN quantity
                         WHEN action IN ('release','consume') THEN -quantity ELSE 0 END), 0)::int AS reserved,
       COALESCE(sum(CASE WHEN action = 'consume' THEN quantity
                         WHEN action = 'restore' THEN -quantity ELSE 0 END), 0)::int AS consumed,
       COALESCE(sum(quantity) FILTER (WHERE action = 'grant'), 0)::int AS granted
     FROM entitlement_ledger WHERE membership_id = $1`,
    [membershipId]
  );
  return {
    available: remainingFromLedger(row),
    reserved: Number(row ? row.reserved : 0),
    consumed: Number(row ? row.consumed : 0),
    granted: Number(row ? row.granted : 0)
  };
}

async function lockChannelMembership(tx, userId, channel) {
  await tx.query(
    "SELECT pg_advisory_xact_lock(404, hashtext($1))",
    [userId + ":" + channel]
  );
  return tx.one(
    `SELECT * FROM memberships
     WHERE user_id = $1 AND channel = $2
       AND status IN ('pending_payment', 'active', 'refund_pending')
     ORDER BY created_at DESC
     LIMIT 1
     FOR UPDATE`,
    [userId, channel]
  );
}

async function loadActiveMembership(tx, userId, channel, { lock = false } = {}) {
  const sql = `SELECT * FROM memberships
     WHERE user_id = $1 AND channel = $2 AND status = 'active'
       AND start_at <= now() AND now() < expires_at
     ORDER BY start_at DESC
     LIMIT 1` + (lock ? " FOR UPDATE" : "");
  return tx.one(sql, [userId, channel]);
}

async function remainingUses(tx, membership) {
  if (!membership || membership.status !== "active") return 0;
  if (membership.channel !== "convenience") return 0;
  // 有效期以数据库事务时钟为准，避免 JS Date 与 PostgreSQL now() 的毫秒偏差。
  const live = await tx.one(
    `SELECT 1 AS ok FROM memberships
     WHERE id = $1 AND status = 'active' AND start_at <= now() AND now() < expires_at`,
    [membership.id]
  );
  if (!live) return 0;
  const balance = await ledgerBalance(tx, membership.id);
  return Math.max(0, balance.available);
}

async function insertLedger(tx, row) {
  await tx.query(
    `INSERT INTO entitlement_ledger (id, user_id, membership_id, entitlement_type,
      order_id, order_item_id, action, quantity, operation_key)
     VALUES ($1, $2, $3, 'noodle_free_use', $4, $5, $6, $7, $8)
     ON CONFLICT (operation_key) DO NOTHING`,
    [row.id, row.userId, row.membershipId, row.orderId || null, row.orderItemId || null,
      row.action, row.quantity, row.operationKey]
  );
}

async function emitEntitlement(tx, insertOutbox, membership, action, quantity, extra, requestId) {
  const remaining = await remainingUses(tx, membership);
  const versionRow = await tx.one(
    "UPDATE memberships SET version = version + 1, updated_at = now() WHERE id = $1 RETURNING version",
    [membership.id]
  );
  await insertOutbox(tx, {
    eventType: "entitlement.updated",
    aggregateType: "membership",
    aggregateId: membership.id,
    aggregateVersion: versionRow.version,
    requestId,
    data: {
      membershipId: membership.id,
      userId: membership.user_id,
      remainingFreeUses: remaining,
      action,
      quantity,
      ...(extra || {})
    }
  });
  membership.version = versionRow.version;
}

async function grantNoodles(tx, membership, quantity, insertOutbox, requestId, id) {
  if (!quantity) return;
  await insertLedger(tx, {
    id: id("el"),
    userId: membership.user_id,
    membershipId: membership.id,
    action: "grant",
    quantity,
    operationKey: "noodle:grant:" + membership.id
  });
  await emitEntitlement(tx, insertOutbox, membership, "grant", quantity, {}, requestId);
}

async function reserveNoodles(tx, order, membership, insertOutbox, requestId, id) {
  const qty = Number(order.noodle_free_qty || 0);
  if (!qty || !membership) return;
  const existing = await tx.one(
    "SELECT id FROM entitlement_ledger WHERE operation_key = $1",
    ["noodle:reserve:" + order.id]
  );
  if (existing) return;
  const available = await remainingUses(tx, membership);
  if (available < qty) fail("ENTITLEMENT_CHANGED", "泡面免费额度已变化");
  await insertLedger(tx, {
    id: id("el"),
    userId: membership.user_id,
    membershipId: membership.id,
    orderId: order.id,
    action: "reserve",
    quantity: qty,
    operationKey: "noodle:reserve:" + order.id
  });
  await emitEntitlement(tx, insertOutbox, membership, "reserve", qty, { orderId: order.id }, requestId);
}

async function orderNoodleState(tx, orderId) {
  const rows = await tx.many(
    "SELECT action, quantity FROM entitlement_ledger WHERE order_id = $1",
    [orderId]
  );
  const reserved = rows.filter(row => row.action === "reserve").reduce((sum, row) => sum + row.quantity, 0)
    - rows.filter(row => row.action === "release" || row.action === "consume").reduce((sum, row) => sum + row.quantity, 0);
  const consumed = rows.filter(row => row.action === "consume").reduce((sum, row) => sum + row.quantity, 0)
    - rows.filter(row => row.action === "restore").reduce((sum, row) => sum + row.quantity, 0);
  return { reserved: Math.max(0, reserved), consumed: Math.max(0, consumed) };
}

async function releaseNoodles(tx, order, insertOutbox, requestId, id) {
  if (!order || !order.membership_id) return;
  const membership = await tx.one("SELECT * FROM memberships WHERE id = $1 FOR UPDATE", [order.membership_id]);
  if (!membership) return;
  const state = await orderNoodleState(tx, order.id);
  if (!state.reserved) return;
  await insertLedger(tx, {
    id: id("el"),
    userId: membership.user_id,
    membershipId: membership.id,
    orderId: order.id,
    action: "release",
    quantity: state.reserved,
    operationKey: "noodle:release:" + order.id
  });
  await emitEntitlement(tx, insertOutbox, membership, "release", state.reserved, { orderId: order.id }, requestId);
}

async function consumeNoodles(tx, order, insertOutbox, requestId, id) {
  if (!order || !order.membership_id) return;
  const membership = await tx.one("SELECT * FROM memberships WHERE id = $1 FOR UPDATE", [order.membership_id]);
  if (!membership) return;
  const state = await orderNoodleState(tx, order.id);
  if (!state.reserved) return;
  await insertLedger(tx, {
    id: id("el"),
    userId: membership.user_id,
    membershipId: membership.id,
    orderId: order.id,
    action: "consume",
    quantity: state.reserved,
    operationKey: "noodle:consume:" + order.id
  });
  await tx.query(
    "UPDATE memberships SET used_noodle_free = TRUE, updated_at = now() WHERE id = $1",
    [membership.id]
  );
  await emitEntitlement(tx, insertOutbox, membership, "consume", state.reserved, { orderId: order.id }, requestId);
}

async function expireRemaining(tx, membership, insertOutbox, requestId, id, action) {
  if (!membership || membership.channel !== "convenience") return;
  const balance = await ledgerBalance(tx, membership.id);
  if (balance.available > 0) {
    await insertLedger(tx, {
      id: id("el"),
      userId: membership.user_id,
      membershipId: membership.id,
      action: "expire",
      quantity: balance.available,
      operationKey: "noodle:" + action + ":" + membership.id
    });
  }
  await emitEntitlement(tx, insertOutbox, membership, action, balance.available, {}, requestId);
}

async function membershipUsed(tx, membership) {
  if (!membership) return false;
  if (membership.used_delivery_waiver || membership.used_min_waiver || membership.used_noodle_free) {
    return true;
  }
  const applied = await tx.one(
    `SELECT 1 AS used FROM orders
     WHERE membership_id = $1 AND payment_status IN ('paid', 'refund_pending', 'partially_refunded', 'refunded')
     LIMIT 1`,
    [membership.id]
  );
  return !!applied;
}

async function markMembershipUsage(tx, order, membership, insertOutbox, requestId) {
  if (!membership || !order) return;
  const plan = plans[order.channel];
  const usedMin = order.subtotal_fen < plan.minSubtotalFen;
  const usedDelivery = order.delivery_fee_fen === 0 && plan.deliveryFeeFen > 0;
  await tx.query(
    `UPDATE memberships SET
       used_min_waiver = used_min_waiver OR $2,
       used_delivery_waiver = used_delivery_waiver OR $3,
       used_noodle_free = used_noodle_free OR $4,
       updated_at = now()
     WHERE id = $1`,
    [membership.id, usedMin, usedDelivery, Number(order.noodle_free_qty || 0) > 0]
  );
  await emitEntitlement(tx, insertOutbox, membership, "apply", 0, {
    orderId: order.id,
    deliverySavingFen: plan.deliveryFeeFen - order.delivery_fee_fen,
    minimumWaived: usedMin
  }, requestId);
}

async function closeUnpaidOrder(tx, order, helpers) {
  if (!order || order.payment_status !== "unpaid") return;
  await helpers.releaseNoodles(tx, order);
  await helpers.releaseReservations(tx, order.id);
  await tx.query(
    `UPDATE orders SET payment_status = 'closed', fulfillment_status = 'cancelled',
      updated_at = now(), version = version + 1 WHERE id = $1 AND payment_status = 'unpaid'`,
    [order.id]
  );
  if (order.quote_id) {
    const purchase = await tx.one(
      "SELECT * FROM membership_purchases WHERE order_id = $1 FOR UPDATE",
      [order.id]
    );
    if (purchase && purchase.payment_status === "unpaid") {
      await tx.query(
        `UPDATE membership_purchases SET payment_status = 'closed', membership_status = 'pending_payment',
          updated_at = now(), version = version + 1 WHERE id = $1`,
        [purchase.id]
      );
    }
  } else {
    const purchase = await tx.one(
      "SELECT * FROM membership_purchases WHERE order_id = $1 FOR UPDATE",
      [order.id]
    );
    if (purchase && purchase.payment_status === "unpaid") {
      await tx.query(
        `UPDATE membership_purchases SET payment_status = 'closed',
          updated_at = now(), version = version + 1 WHERE id = $1`,
        [purchase.id]
      );
    }
  }
}

async function expireDue(tx, helpers) {
  const expired = await tx.many(
    `SELECT * FROM memberships
     WHERE status = 'active' AND expires_at <= now()
     FOR UPDATE`
  );
  for (const membership of expired) {
    await tx.query(
      `UPDATE memberships SET status = 'expired', updated_at = now(), version = version + 1
       WHERE id = $1 AND status = 'active'`,
      [membership.id]
    );
    await tx.query(
      `UPDATE membership_purchases SET membership_status = 'expired', updated_at = now(), version = version + 1
       WHERE id = $1`,
      [membership.purchase_id]
    );
    membership.status = "expired";
    await expireRemaining(tx, membership, helpers.insertOutbox, helpers.requestId || "expire", helpers.id, "expire");
  }

  const staleOrders = await tx.many(
    `SELECT o.* FROM orders o
     LEFT JOIN quotes q ON q.id = o.quote_id
     WHERE o.payment_status = 'unpaid'
       AND COALESCE(q.expires_at, o.submitted_at + interval '5 minutes') <= now()
     FOR UPDATE OF o`
  );
  for (const order of staleOrders) {
    const payment = await tx.one(
      `SELECT * FROM payments WHERE order_id = $1 AND status IN ('created', 'pending') FOR UPDATE`,
      [order.id]
    );
    if (payment) {
      await tx.query(
        `UPDATE payments SET status = 'closed', updated_at = now(), version = version + 1 WHERE id = $1`,
        [payment.id]
      );
    }
    await closeUnpaidOrder(tx, order, helpers);
  }

  const stalePurchases = await tx.many(
    `SELECT * FROM membership_purchases
     WHERE payment_status = 'unpaid' AND order_id IS NULL
       AND created_at + interval '5 minutes' <= now()
     FOR UPDATE`
  );
  for (const purchase of stalePurchases) {
    const payment = await tx.one(
      `SELECT * FROM payments
       WHERE membership_purchase_id = $1 AND status IN ('created', 'pending') FOR UPDATE`,
      [purchase.id]
    );
    if (payment) {
      await tx.query(
        `UPDATE payments SET status = 'closed', updated_at = now(), version = version + 1 WHERE id = $1`,
        [payment.id]
      );
    }
    await tx.query(
      `UPDATE membership_purchases SET payment_status = 'closed', updated_at = now(), version = version + 1
       WHERE id = $1 AND payment_status = 'unpaid'`,
      [purchase.id]
    );
  }
}

async function membershipView(tx, userId) {
  const items = [];
  for (const plan of Object.values(plans)) {
    const active = await loadActiveMembership(tx, userId, plan.channel);
    const pending = await tx.one(
      `SELECT * FROM membership_purchases
       WHERE user_id = $1 AND channel = $2 AND payment_status IN ('unpaid', 'refund_pending')
       ORDER BY created_at DESC LIMIT 1`,
      [userId, plan.channel]
    );
    const remaining = await remainingUses(tx, active);
    items.push({
      channel: plan.channel,
      passId: plan.passId,
      active: !!active,
      status: active ? active.status : (pending ? pending.membership_status : "inactive"),
      membershipId: active ? active.id : null,
      startAt: active ? iso(active.start_at) : null,
      expiresAt: active ? iso(active.expires_at) : null,
      remainingDays: active ? Math.ceil((new Date(active.expires_at) - Date.now()) / 86400000) : 0,
      remainingFreeNoodleUses: remaining
    });
  }
  return { serverTime: iso(Date.now()), account: userId, items };
}

function memberContext(membership, remaining) {
  if (!membership) return { member: null, available: remaining || 0 };
  return {
    member: { membershipId: membership.id, channel: membership.channel },
    available: remaining
  };
}

module.exports = {
  SESSION_MS,
  DURATION_MS,
  iso,
  ledgerBalance,
  lockChannelMembership,
  loadActiveMembership,
  remainingUses,
  grantNoodles,
  reserveNoodles,
  releaseNoodles,
  consumeNoodles,
  expireRemaining,
  membershipUsed,
  markMembershipUsage,
  expireDue,
  membershipView,
  memberContext,
  closeUnpaidOrder
};
