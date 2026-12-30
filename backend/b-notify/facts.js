"use strict";

// V1.4, origin/main 4f97d0e. A's older B checkout lacks the A09 envelope fields.
// Keep the adapter local. Never persist the source payload, free text, codes or addresses.
const { validate } = require("../mock/lib/schema");
const envelope = require("../../docs/contracts/schemas/event-envelope.schema.json");

const labels = {
  "payment.succeeded": "付款成功", "payment.exception": "付款异常",
  "membership.activated": "会员已开通", "entitlement.updated": "会员权益已更新",
  "merchant.order_created": "本店有新订单", "merchant.accepted": "门店已接单",
  "merchant.ready": "门店已出餐", "merchant.rejected": "门店拒单，待协调",
  "merchant.timeout": "门店接单超时", "merchant.accept_paused": "门店暂停接单",
  "merchant.accept_mode_changed": "接单模式已变更",
  "delivery.task_opened": "有可领取任务", "delivery.claimed": "跑腿已领取",
  "delivery.task_updated": "配送任务变更", "delivery.picked_up": "已取齐餐品",
  "delivery.item_delivered": "一项配送明细已送达", "delivery.completed": "订单已送达",
  "delivery.timeout": "配送超时", "order.cancelled": "订单取消",
  "refund.updated": "退款进度更新", "refund.exception": "退款异常",
  "admin.exception_updated": "异常处理进度更新", "print.requested": "收到打印请求（仅留痕）",
  "print.failed": "打印异常", "notification.failed": "通知异常"
};
const schema = {
  ...envelope, properties: {
    ...envelope.properties, eventType: { type: "string", enum: Object.keys(labels) },
    businessType: { type: "string" }, parentOrderId: { type: ["null", "string"] },
    subOrderId: { type: ["null", "string"] }, status: { type: "string" }
  }
};

function check(value, code = "BAD_EVENT") {
  if (!value) throw new Error(code);
}

function id(value) {
  check(typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value));
  return value;
}

function consistent(...values) {
  const keys = values.filter(v => v != null).map(id);
  check(new Set(keys).size <= 1, "REFERENCE_CONFLICT");
  return keys[0] ?? null;
}

function normalize(raw, orders, events) {
  check(raw && !validate(schema, raw).length && Number.isSafeInteger(raw.aggregateVersion));
  const { eventType: type, aggregateType: kind, data: d } = raw;
  const aggregateId = id(raw.aggregateId);
  const entity = name => name === kind ? aggregateId : null;
  const sub = consistent(raw.subOrderId, d.merchantOrderId, entity("merchant_order"));
  const task = consistent(d.taskId, entity("delivery_task"));
  const merchant = consistent(raw.merchantId, d.merchantId, entity("merchant"));
  const purchase = consistent(d.membershipPurchaseId, entity("membership_purchase"));
  const combined = purchase && type !== "payment.succeeded" ?
    events.find(x => x.eventType === "payment.succeeded" && x.membershipPurchaseId === purchase)?.orderId : null;
  const orderId = consistent(raw.parentOrderId, d.orderId, entity("order"), combined,
    sub && orders.find(o => o.stores.some(s => s.id === sub))?.orderId,
    task && orders.find(o => o.taskId === task)?.orderId);
  const status = d.status ?? d.kitchenStatus ?? raw.status ?? type.split(".")[1];
  const channel = d.channel ?? null;
  if (type === "payment.succeeded") {
    check((orderId || purchase) && d.mock === true && Number.isSafeInteger(d.amountFen) &&
      d.amountFen >= 0 && ["wechat_mock", "alipay_mock"].includes(d.payChannel), "INVALID_MOCK_PAYMENT");
  }
  if (type === "membership.activated") check(d.mock === true && d.userId && d.membershipId === aggregateId);
  if (type.startsWith("merchant.") && type !== "merchant.accept_mode_changed") check(sub && orderId, "MISSING_ORDER_LINK");
  if (type === "merchant.accept_mode_changed") check(merchant);
  if (type === "order.cancelled") check(orderId);
  if (type.startsWith("delivery.") && kind !== "runner_trip") check(task && orderId, "MISSING_TASK_LINK");
  if (type === "delivery.claimed") check(d.runnerId && d.tripId &&
    Number.isSafeInteger(d.tripOrderCount) && d.tripOrderCount >= 1 && d.tripOrderCount <= 5 &&
    Number.isSafeInteger(d.rewardFen) && d.rewardFen > 0);
  if (type === "delivery.task_opened") {
    check(d.campusId && ["hot_food", "convenience"].includes(channel) &&
      Number.isSafeInteger(d.merchantCount) && d.merchantCount > 0);
  }
  const event = {
    eventId: id(raw.eventId), requestId: id(raw.requestId), eventType: type, occurredAt: raw.occurredAt,
    aggregateType: id(kind), aggregateId, version: raw.aggregateVersion, status: id(status),
    merchantOrderId: sub, orderId, taskId: task, merchantId: merchant, membershipPurchaseId: purchase,
    userId: consistent(d.userId), runnerId: consistent(d.runnerId), campusId: consistent(d.campusId),
    channel: consistent(channel), stage: consistent(d.stage), tripId: consistent(d.tripId),
    merchantCount: type === "delivery.task_opened" ? d.merchantCount : null
  };
  // A single PG order cancellation can have one event per shop at exactly the same version.
  let key = [kind, aggregateId, event.version, sub, event.stage, event.status];
  if (type === "payment.succeeded") key = [orderId || purchase];
  if (type === "membership.activated") key = [id(d.membershipId)];
  if (type === "merchant.accepted" || type === "merchant.order_created") key = [sub];
  if (type === "delivery.claimed") key = [task, event.tripId];
  if (type === "delivery.completed") key = [task];
  if (type === "refund.exception") key = [id(d.refundId), id(d.code)];
  if (type === "payment.exception" || kind === "runner_trip") key = [raw.dedupeKey];
  return { event, key: JSON.stringify([type, ...key]) };
}

function snapshot(view, e, previous) {
  check(view?.orderId === e.orderId && ["hot_food", "convenience"].includes(view.channel), "ORDER_MISMATCH");
  if (e.channel && ["hot_food", "convenience"].includes(e.channel)) check(e.channel === view.channel, "CHANNEL_MISMATCH");
  const stores = view.merchantOrders.map(row => ({
    id: id(row.merchantOrderId), merchantId: id(row.merchantId), status: id(row.kitchenStatus)
  }));
  check(new Set(stores.map(s => s.id)).size === stores.length &&
    new Set(stores.map(s => s.merchantId)).size === stores.length, "AMBIGUOUS_STORES");
  if (e.merchantOrderId || e.merchantId) {
    const store = stores.find(s => e.merchantOrderId ? s.id === e.merchantOrderId : s.merchantId === e.merchantId);
    check(store && (!e.merchantId || store.merchantId === e.merchantId), "STORE_MISMATCH");
    e.merchantId = store.merchantId;
    e.merchantOrderId = store.id;
  }
  // Memory Mock removes cancelled tasks from order detail. Retain the last known
  // assignee solely for the cancellation notice. Never infer a new assignment.
  const closed = view.fulfillmentStatus === "cancelled" || previous?.cancelled === true;
  const taskId = consistent(view.deliveryTaskId ?? (closed ? previous?.taskId : null));
  const sameTask = taskId && previous?.taskId === taskId;
  const order = {
    orderId: e.orderId, channel: view.channel, stores, taskId, paymentStatus: id(view.paymentStatus),
    cancelled: closed,
    delivery: closed ? "cancelled" : view.deliveryStatus ?? null,
    campusId: consistent(view.taskCampusId, sameTask ? previous.campusId : null),
    runnerId: sameTask ? previous.runnerId : null, offered: sameTask ? previous.offered : false,
    blocked: sameTask ? previous.blocked : false
  };
  if (order.cancelled || order.delivery !== "unassigned" || order.paymentStatus !== "paid" ||
      stores.some(s => !["accepted", "preparing", "ready"].includes(s.status))) order.offered = false;
  if (e.campusId && order.campusId) check(e.campusId === order.campusId, "CAMPUS_MISMATCH");
  return order;
}

function storeSummary(view, store) {
  const items = view.items.filter(line => line.merchantId === store.merchantId);
  check(items.length, "MISSING_STORE_ITEMS");
  return items.map(item => {
    check(Number.isSafeInteger(item.quantity) && item.quantity > 0);
    const cups = item.noodleServiceQty ?? 0;
    check(Number.isSafeInteger(cups) && cups >= 0 && cups <= item.quantity);
    check(typeof item.name === "string" && item.name.trim().length > 0);
    const name = item.name.replace(/[\r\n\t]/g, " ").slice(0, 80);
    return name + " ×" + item.quantity + (cups ? "（冲泡 " + cups + " 份）" : "");
  }).join("、");
}

function orderNoOf(view) {
  if (typeof view?.orderNo === "string" && view.orderNo.trim()) {
    return view.orderNo.trim().replace(/[\r\n\t]/g, " ").slice(0, 64);
  }
  return typeof view?.orderId === "string" ? view.orderId : "";
}

function dormSummary(view) {
  const addr = view?.address;
  if (!addr || typeof addr !== "object") return "";
  const rawBuilding = String(addr.buildingName || addr.buildingHint || addr.dorm || addr.buildingId || "").trim();
  const rawRoom = String(addr.roomNo || addr.room || "").trim();
  const rawBed = String(addr.bedLabel || addr.bed || "").trim();
  const parts = [];
  if (rawBuilding) parts.push(rawBuilding);
  if (rawRoom) parts.push(/寝|室/.test(rawRoom) ? rawRoom : rawRoom + "寝");
  if (rawBed) parts.push(/床/.test(rawBed) ? rawBed : rawBed + "床");
  return parts.join(" ").replace(/[\r\n\t]/g, " ").slice(0, 80);
}

module.exports = { normalize, snapshot, storeSummary, orderNoOf, dormSummary, labels, check, id };
