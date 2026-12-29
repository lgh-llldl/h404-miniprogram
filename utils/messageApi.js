"use strict";

const vip = require("./vip");

function resolveProofUrl(photoUrl) {
  if (typeof photoUrl !== "string" || !photoUrl.trim()) return "";
  const trimmed = photoUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) {
    let base = "";
    try {
      base = (vip.mock && vip.mock.baseURL) || "";
    } catch (e) {
      base = "";
    }
    const origin = base.replace(/\/api\/v1\/?$/, "");
    return origin ? origin + trimmed : trimmed;
  }
  return trimmed;
}

function deliveryText(row) {
  const text = row?.content || "";
  if (row?.type !== "order_delivered" || !/^H[A-F0-9]{5,}$/i.test(row.orderNo) ||
      text !== "订单已送达（订单号 " + row.orderNo + "）") return text;
  const no = row.displayOrderNo;
  return /^\d{3,4}$/.test(no) ? "订单已送达（订单号 " + no + "）" : text;
}

function mapMessage(row) {
  if (!row || !row.messageId) return null;
  const photoUrl = row.photoUrl || null;
  return {
    messageId: row.messageId,
    orderId: row.orderId || "",
    displayOrderNo: row.displayOrderNo ?? null,
    businessDate: row.businessDate || "",
    orderNo: row.orderNo || "",
    type: row.type || "order_delivered",
    title: row.title || "跑腿配送通知",
    content: deliveryText(row) || "订单已送达",
    photoUrl,
    resolvedPhotoUrl: resolveProofUrl(photoUrl),
    createdAt: row.createdAt ? Date.parse(row.createdAt) : Date.now(),
    createdAtIso: row.createdAt || "",
    readAt: row.readAt || null,
    isUnread: !row.readAt
  };
}

async function fetchMessages() {
  const data = await vip.request("/messages");
  const items = (data.items || []).map(mapMessage).filter(Boolean);
  const unreadCount = typeof data.unreadCount === "number"
    ? data.unreadCount
    : items.filter((m) => m.isUnread).length;
  return { items, unreadCount };
}

async function markMessageRead(messageId, batch) {
  if (!messageId) return { messageId: "", readAt: null, unreadCount: 0 };
  return vip.request("/messages/" + encodeURIComponent(messageId) + "/read", {}, undefined, batch);
}

module.exports = {
  resolveProofUrl,
  deliveryText,
  mapMessage,
  fetchMessages,
  markMessageRead
};
