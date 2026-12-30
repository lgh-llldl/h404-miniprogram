"use strict";

const crypto = require("node:crypto");
const { fail } = require("../mock/lib/quote");
const { enforceAdminSeparation, recordDeniedAudit } = require("./admin_rbac");

const ACTIVE = new Set(["open", "in_review"]);
const ALL_STATUSES = new Set(["open", "in_review", "resolved", "closed", "rejected"]);
const ADMIN_DECISION_TARGETS = new Set(["in_review", "resolved", "closed", "rejected"]);
const TERMINAL_STATUSES = new Set(["resolved", "closed", "rejected"]);

function id(prefix) {
  return prefix + "_" + crypto.randomBytes(6).toString("hex");
}

function iso(value) {
  return new Date(value).toISOString();
}

function ticketView(row) {
  const view = {
    ticketId: row.id,
    ticketNo: row.ticket_no,
    orderId: row.order_id,
    kind: row.kind,
    description: row.description,
    status: row.status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    closedAt: row.closed_at ? iso(row.closed_at) : null
  };
  if (row.customer_id !== undefined) view.customerId = row.customer_id;
  if (row.order_no !== undefined) view.orderNo = row.order_no;
  if (row.channel !== undefined) view.channel = row.channel;
  if (row.total_fen !== undefined) view.totalFen = Number(row.total_fen);
  if (row.payment_status !== undefined) view.paymentStatus = row.payment_status;
  if (row.fulfillment_status !== undefined) view.fulfillmentStatus = row.fulfillment_status;
  return view;
}

function createAfterSales({ db, beginIdempotency, finishIdempotency, envelope }) {
  async function listForOrder(orderId) {
    const rows = await db.many(
      "SELECT * FROM after_sales_tickets WHERE order_id = $1 ORDER BY created_at DESC, id DESC",
      [orderId]
    );
    return rows.map(ticketView);
  }

  function summaryOf(tickets) {
    const open = tickets.filter((t) => ACTIVE.has(t.status));
    return {
      openCount: open.length,
      latestStatus: tickets[0] ? tickets[0].status : null,
      latestId: tickets[0] ? tickets[0].ticketId : null
    };
  }

  async function assertOrderOwner(tx, orderId, userId) {
    const order = await tx.one(
      "SELECT id, customer_id, payment_status, fulfillment_status FROM orders WHERE id = $1 FOR UPDATE",
      [orderId]
    );
    if (!order) fail("NOT_FOUND", "订单不存在", 404);
    if (order.customer_id !== userId) fail("FORBIDDEN", "不能操作其他顾客订单", 403);
    return order;
  }

  async function createTicket({ userId, orderId, description, kind = "missing_item", key, hash, requestId }) {
    if (!key) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    const text = String(description || "").trim();
    if (!text || text.length > 500) fail("VALIDATION_ERROR", "请说明少了什么（1-500字）", 400);
    if (kind !== "missing_item" && kind !== "other") fail("VALIDATION_ERROR", "售后类型无效", 400);

    return db.withTransaction(async (tx) => {
      const replay = await beginIdempotency(tx, userId, key, hash);
      if (replay) {
        if (replay.status >= 400) fail(replay.body.code, replay.body.message, replay.status);
        return { status: replay.status, body: replay.body, replayed: true };
      }

      await assertOrderOwner(tx, orderId, userId);

      const active = await tx.one(
        "SELECT id FROM after_sales_tickets WHERE order_id = $1 AND status IN ('open', 'in_review') FOR UPDATE",
        [orderId]
      );
      if (active) {
        fail("AFTER_SALES_EXISTS", "该订单已有进行中的售后", 409);
      }

      const ticketId = id("ast");
      const ticketNo = "AS" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString("hex").toUpperCase();
      let row;
      try {
        row = await tx.one(
          "INSERT INTO after_sales_tickets (id, ticket_no, order_id, customer_id, kind, description, status) VALUES ($1, $2, $3, $4, $5, $6, 'open') RETURNING *",
          [ticketId, ticketNo, orderId, userId, kind, text]
        );
      } catch (err) {
        if (err && err.code === "23505") {
          fail("AFTER_SALES_EXISTS", "该订单已有进行中的售后", 409);
        }
        throw err;
      }

      const data = ticketView(row);
      const body = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, key, 200, body);
      return { status: 200, body, replayed: false };
    });
  }

  async function listTickets(orderId, auth) {
    if (auth.role !== "customer") fail("FORBIDDEN", "无权限", 403);
    const order = await db.one("SELECT id, customer_id FROM orders WHERE id = $1", [orderId]);
    if (!order) fail("NOT_FOUND", "订单不存在", 404);
    if (order.customer_id !== auth.userId) fail("FORBIDDEN", "不能查看其他顾客订单", 403);
    const items = await listForOrder(orderId);
    return { items, afterSalesSummary: summaryOf(items) };
  }

  async function listAllTickets(auth, filters = {}) {
    if (!auth || auth.role !== "admin") fail("FORBIDDEN", "无管理员权限", 403);
    try {
      enforceAdminSeparation({
        auth,
        actionKey: "management:read",
        businessId: "after_sales",
        requestId: filters.requestId || null
      });
    } catch (err) {
      await recordDeniedAudit(db, err);
      throw err;
    }
    const where = [];
    const args = [];
    if (filters.status) {
      if (!ALL_STATUSES.has(filters.status)) fail("VALIDATION_ERROR", "售后状态筛选无效", 400);
      args.push(filters.status);
      where.push("t.status = $" + args.length);
    }
    if (filters.orderId) {
      args.push(String(filters.orderId));
      where.push("t.order_id = $" + args.length);
    }
    const sql =
      "SELECT t.*, o.order_no, o.channel, o.total_fen, o.payment_status, o.fulfillment_status " +
      "FROM after_sales_tickets t JOIN orders o ON o.id = t.order_id " +
      (where.length ? "WHERE " + where.join(" AND ") + " " : "") +
      "ORDER BY t.created_at DESC, t.id DESC";
    const rows = await db.many(sql, args);
    return { items: rows.map(ticketView) };
  }

  async function decideTicket({ auth, ticketId, status, reason, key, hash, requestId }) {
    if (!auth || auth.role !== "admin") fail("FORBIDDEN", "无管理员权限", 403);
    if (!key || String(key).trim().length < 8) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    if (!ADMIN_DECISION_TARGETS.has(status)) {
      fail("VALIDATION_ERROR", "售后处理目标状态无效", 400);
    }
    const trimmedReason = typeof reason === "string" ? reason.trim() : "";
    if (!trimmedReason || trimmedReason.length > 500) {
      fail("VALIDATION_ERROR", "售后处理须注明原因（1-500字）", 400);
    }

    try {
      return await db.withTransaction(async (tx) => {
        const authorize = async () => {
          enforceAdminSeparation({
            auth,
            actionKey: "management:after_sales",
            businessId: ticketId,
            requestId
          });
        };
        const replay = await beginIdempotency(
          tx,
          auth.userId,
          key,
          hash + ":" + (auth.roleId || auth.userId),
          false,
          authorize
        );
        if (replay) return replay;

        const current = await tx.one(
          "SELECT * FROM after_sales_tickets WHERE id = $1 FOR UPDATE",
          [ticketId]
        );
        if (!current) fail("NOT_FOUND", "售后单不存在", 404);
        if (!ACTIVE.has(current.status)) {
          fail("ORDER_STATE_CONFLICT", "售后单已关闭，不可重复处理", 409);
        }
        if (current.status === "in_review" && status === "in_review") {
          fail("ORDER_STATE_CONFLICT", "售后单已在处理中", 409);
        }

        const closing = TERMINAL_STATUSES.has(status);
        const updated = await tx.one(
          "UPDATE after_sales_tickets SET status = $2, updated_at = now(), closed_at = CASE WHEN $3 THEN now() ELSE NULL END WHERE id = $1 RETURNING *",
          [ticketId, status, closing]
        );

        await tx.query(
          "INSERT INTO audit_logs(id, actor_id, action, business_id, summary, before_diff, after_diff, request_id) VALUES(gen_random_uuid(), $1, 'admin.after_sales', $2, $3, $4, $5, $6)",
          [
            auth.actorId || auth.userId,
            ticketId,
            trimmedReason,
            { status: current.status, closedAt: current.closed_at },
            { status: updated.status, closedAt: updated.closed_at },
            requestId
          ]
        );

        const order = await tx.one(
          "SELECT order_no, channel, total_fen, payment_status, fulfillment_status FROM orders WHERE id = $1",
          [updated.order_id]
        );
        const data = {
          ...ticketView({ ...updated, ...(order || {}) }),
          reason: trimmedReason
        };
        const body = envelope("OK", "成功", data, requestId);
        await finishIdempotency(tx, auth.userId, key, 200, body);
        return { status: 200, body };
      });
    } catch (err) {
      await recordDeniedAudit(db, err);
      throw err;
    }
  }

  async function statusHistory(orderId) {
    const rows = await db.many(
      "SELECT id, entity_type, entity_id, from_status, to_status, reason, created_at FROM status_history WHERE entity_type IN ('order', 'merchant_order', 'delivery_task') AND (entity_id = $1 OR entity_id IN (SELECT id FROM merchant_orders WHERE order_id = $1) OR entity_id IN (SELECT id FROM delivery_tasks WHERE order_id = $1)) ORDER BY created_at ASC, id ASC",
      [orderId]
    );
    return rows.map((row) => ({
      historyId: row.id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      fromStatus: row.from_status,
      toStatus: row.to_status,
      reason: row.reason,
      createdAt: iso(row.created_at)
    }));
  }

  return {
    listForOrder,
    summaryOf,
    createTicket,
    listTickets,
    listAllTickets,
    decideTicket,
    statusHistory,
    ticketView
  };
}

module.exports = { createAfterSales, ACTIVE };
