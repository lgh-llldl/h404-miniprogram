"use strict";

const crypto = require("node:crypto");
const { fail } = require("../mock/lib/quote");

const ACTIVE = new Set(["open", "in_review"]);

function id(prefix) {
  return prefix + "_" + crypto.randomBytes(6).toString("hex");
}

function iso(value) {
  return new Date(value).toISOString();
}

function ticketView(row) {
  return {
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

  return { listForOrder, summaryOf, createTicket, listTickets, statusHistory, ticketView };
}

module.exports = { createAfterSales, ACTIVE };
