"use strict";

const { randomUUID } = require("node:crypto");
const { fail } = require("../mock/lib/quote");
const { PHOTO_ID_RE, makePhotoId, validateProofUpload } = require("../mock/lib/proof");

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function messageView(row) {
  return {
    messageId: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    displayOrderNo: row.display_order_no, businessDate: row.business_day,
    type: row.type,
    title: row.title,
    content: row.content,
    photoUrl: row.photo_url || null,
    createdAt: iso(row.created_at),
    readAt: iso(row.read_at),
  };
}

function createMessagesService(db) {
  async function uploadDeliveryProof(auth, body) {
    if (!auth) fail("UNAUTHORIZED", "未登录", 401);
    if (auth.role !== "runner") fail("FORBIDDEN", "仅跑腿员可上传送达凭证照片", 403);
    const taskId = typeof body?.taskId === "string" ? body.taskId.trim() : "";
    if (!taskId) fail("VALIDATION_ERROR", "缺少配送任务 ID", 400);
    const task = await db.one(
      "SELECT id, order_id, runner_id, status FROM delivery_tasks WHERE id=$1",
      [taskId],
    );
    if (!task) fail("NOT_FOUND", "配送任务不存在", 404);
    if (task.runner_id !== auth.runnerId) fail("FORBIDDEN", "无权上传该任务的送达凭证", 403);
    if (["cancelled", "delivered"].includes(task.status)) {
      fail("ORDER_STATE_CONFLICT", "当前任务状态不可上传送达凭证", 409);
    }
    const parsed = await validateProofUpload(body);
    if (parsed.error) fail("VALIDATION_ERROR", parsed.error, 400);
    return db.withTransaction(async tx => {
      const current = await tx.one("SELECT runner_id,status FROM delivery_tasks WHERE id=$1 FOR UPDATE",[taskId]);
      if (!current || current.runner_id !== auth.runnerId || ["cancelled","delivered"].includes(current.status))
        fail("ORDER_STATE_CONFLICT","任务已变更",409);
      const usage = await tx.one(`SELECT count(*)::int n, min(id) FILTER (WHERE data_base64=$3) duplicate
        FROM delivery_proofs WHERE task_id=$1 AND runner_id=$2 AND order_id=$4`,
        [taskId,auth.runnerId,parsed.dataBase64,task.order_id]);
      // Retry after a lost response does not consume storage again.
      if (!usage.duplicate && usage.n >= 10) fail("RATE_LIMITED","凭证数量已达上限，请联系管理员",429);
      const photoId = usage.duplicate || makePhotoId();
      if (!usage.duplicate) await tx.query(
        `INSERT INTO delivery_proofs (id, task_id, order_id, runner_id, content_type, byte_size, data_base64)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [photoId, task.id, task.order_id, auth.runnerId, parsed.contentType, parsed.byteSize, parsed.dataBase64],
      );
      return { photoId, proofPhotoUrl: "/api/v1/delivery-proofs/" + photoId,
        contentType: parsed.contentType, byteSize: parsed.byteSize };
    });
  }

  async function getDeliveryProof(photoId, auth) {
    if (!auth) fail("UNAUTHORIZED", "未登录", 401);
    if (typeof photoId !== "string" || !PHOTO_ID_RE.test(photoId)) {
      fail("NOT_FOUND", "送达凭证照片不存在", 404);
    }
    const row = await db.one(
      `SELECT p.id,p.content_type,p.byte_size,p.data_base64 FROM delivery_proofs p
       JOIN orders o ON o.id=p.order_id JOIN delivery_tasks t ON t.id=p.task_id AND t.order_id=o.id
       WHERE p.id=$1 AND (($2='customer' AND o.customer_id=$3 AND o.fulfillment_status='delivered'
         AND o.delivery_proof_url='/api/v1/delivery-proofs/'||p.id)
         OR ($2='runner' AND p.runner_id=$4 AND t.runner_id=$4 AND t.status IN ('assigned','picked_up','delivering')))`,
      [photoId,auth.role,auth.userId,auth.runnerId],
    );
    if (!row) fail("NOT_FOUND", "送达凭证照片不存在", 404);
    return {
      photoId: row.id,
      contentType: row.content_type,
      byteSize: row.byte_size,
      buffer: Buffer.from(row.data_base64, "base64"),
    };
  }

  async function listMessages(auth) {
    if (!auth) fail("UNAUTHORIZED", "未登录", 401);
    if (auth.role !== "customer") fail("FORBIDDEN", "仅顾客可查看消息", 403);
    const rows = await db.many(
      `SELECT m.id, m.order_id, m.order_no, m.type, m.title, m.content, m.photo_url, m.created_at, m.read_at,
              o.display_order_no, o.business_date::text business_day
         FROM customer_messages m LEFT JOIN orders o ON o.id=m.order_id AND o.customer_id=m.customer_id
        WHERE m.customer_id=$1
        ORDER BY m.created_at DESC, m.id DESC`,
      [auth.userId],
    );
    const unreadCount = rows.reduce((sum, row) => sum + (row.read_at ? 0 : 1), 0);
    return {
      items: rows.map(messageView),
      unreadCount,
    };
  }

  async function markMessageRead(auth, messageId) {
    if (!auth) fail("UNAUTHORIZED", "未登录", 401);
    if (auth.role !== "customer") fail("FORBIDDEN", "仅顾客可标记消息已读", 403);
    if (typeof messageId !== "string" || !messageId.trim()) {
      fail("VALIDATION_ERROR", "消息 ID 无效", 400);
    }
    return db.withTransaction(async (tx) => {
      const existing = await tx.one(
        "SELECT id, customer_id, read_at FROM customer_messages WHERE id=$1 FOR UPDATE",
        [messageId],
      );
      if (!existing) fail("NOT_FOUND", "消息不存在", 404);
      if (existing.customer_id !== auth.userId) fail("FORBIDDEN", "无权操作其他顾客的消息", 403);
      const updated = await tx.one(
        `UPDATE customer_messages
            SET read_at = COALESCE(read_at, clock_timestamp())
          WHERE id=$1
          RETURNING id, read_at`,
        [messageId],
      );
      const countRow = await tx.one(
        "SELECT count(*)::int AS n FROM customer_messages WHERE customer_id=$1 AND read_at IS NULL",
        [auth.userId],
      );
      return {
        messageId: updated.id,
        readAt: iso(updated.read_at),
        unreadCount: countRow.n,
      };
    });
  }

  async function createDeliveredMessage(tx, { customerId, orderId, orderNo, photoUrl }) {
    const messageId = "msg_" + randomUUID().replace(/-/g, "").slice(0, 16);
    await tx.query(
      `INSERT INTO customer_messages (id, customer_id, order_id, order_no, type, title, content, photo_url, created_at, read_at)
       VALUES ($1, $2, $3, $4, 'order_delivered', '跑腿配送通知', $5, $6, clock_timestamp(), NULL)`,
      [messageId, customerId, orderId, orderNo, "订单已送达（订单号 " + orderNo + "）", photoUrl],
    );
    return messageId;
  }

  return {
    uploadDeliveryProof,
    getDeliveryProof,
    listMessages,
    markMessageRead,
    createDeliveredMessage,
  };
}

module.exports = { createMessagesService, messageView };
