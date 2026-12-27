const vip = require("./vip");
const { yuan } = require("../data/vip-config");
const { statusPhrase, statusTag } = require("./orderStatus");

function mapStudentStatus(api) {
  if (api.studentStatus) {
    return {
      status: api.studentStatus,
      statusText: api.studentStatusText || statusPhrase(api.studentStatus)
    };
  }
  const pay = api.paymentStatus;
  const ful = api.fulfillmentStatus;
  const del = api.deliveryStatus;
  if (pay === "unpaid" || ful === "pending_payment") return { status: "unpaid", statusText: "待支付" };
  if (ful === "cancelled" || pay === "closed") return { status: "cancelled", statusText: "已取消" };
  if (ful === "delivered" || del === "delivered") return { status: "delivered", statusText: statusPhrase("delivered") };
  if (del === "delivering") return { status: "building", statusText: statusPhrase("building") };
  if (del === "picked_up" || del === "assigned") return { status: "picked", statusText: statusPhrase("picked") };
  if (ful === "ready" || ful === "delivering") return { status: "picked", statusText: statusPhrase("picked") };
  if (ful === "preparing") return { status: "cooking", statusText: statusPhrase("cooking") };
  if (pay === "refund_pending") return { status: "paid", statusText: "售后中" };
  if (ful === "paid" || pay === "paid") return { status: "paid", statusText: statusPhrase("paid") };
  if (pay === "refunded") return { status: "delivered", statusText: "已退款" };
  return { status: ful || "paid", statusText: "处理中" };
}

// 顾客送达码（4 位）：接口返回 deliveryCode 时直接使用；PostgreSQL 只保存哈希，
// GET /orders/:id 不再回显明文，此时回退到本机下单时缓存的 cred（按订单 id 匹配）。
function cachedCred(orderId) {
  if (typeof wx === "undefined" || !wx || typeof wx.getStorageSync !== "function") return "";
  try {
    const cached = wx.getStorageSync("h404_orders");
    if (!Array.isArray(cached)) return "";
    const hit = cached.find((o) => o && o.id === orderId);
    const cred = hit && (hit.cred || hit.deliveryCode);
    return typeof cred === "string" || typeof cred === "number" ? String(cred) : "";
  } catch (e) {
    return "";
  }
}

function toPageOrder(api) {
  if (!api || !api.orderId) return null;
  const st = mapStudentStatus(api);
  const items = (api.items || []).map((item) => ({
    id: item.skuId,
    skuId: item.skuId,
    name: item.name,
    num: item.quantity,
    price: yuan(item.unitPriceFen),
    packs: item.spec ? [item.spec] : [],
    remark: item.remark || ""
  }));
  const note = items.map((i) => i.remark).filter(Boolean)[0] || "";
  const rawAddr = api.address || null;
  const address = rawAddr ? {
    dorm: rawAddr.dorm || rawAddr.buildingHint || rawAddr.buildingName || "",
    room: rawAddr.room || rawAddr.roomNo || "",
    bed: rawAddr.bed || rawAddr.bedLabel || "",
    phone: rawAddr.phone || rawAddr.contactPhone || ""
  } : null;
  return {
    id: api.orderId,
    cred: api.deliveryCode ? String(api.deliveryCode) : cachedCred(api.orderId),
    deliveryCode: api.deliveryCode ? String(api.deliveryCode) : cachedCred(api.orderId),
    orderNo: api.orderNo,
    channel: api.channel,
    items,
    address,
    note,
    total: yuan(api.goodsTotalFen != null ? api.goodsTotalFen : api.subtotalFen),
    paidTotal: yuan(api.totalFen),
    bill: {
      subtotal: yuan(api.subtotalFen),
      deliveryFee: yuan(api.deliveryFeeFen),
      noodleServiceFee: yuan(api.noodleServiceFeeFen),
      pass: yuan(api.passFen),
      discount: yuan(api.discountFen)
    },
    passName: api.passFen ? "月卡" : "",
    noodleQty: (api.noodleFreeQty || 0) + (api.noodlePaidQty || 0),
    status: st.status,
    statusText: st.statusText,
    createdAt: api.createdAt ? Date.parse(api.createdAt) : Date.now(),
    paymentStatus: api.paymentStatus,
    fulfillmentStatus: api.fulfillmentStatus,
    deliveryStatus: api.deliveryStatus,
    merchantOrders: api.merchantOrders || [],
    afterSales: api.afterSales || [],
    afterSalesSummary: api.afterSalesSummary || { openCount: 0, latestStatus: null, latestId: null },
    statusHistory: api.statusHistory || []
  };
}

async function fetchMyOrders() {
  const data = await vip.request("/orders");
  return (data.items || []).map(toPageOrder).filter(Boolean);
}

async function fetchOrderDetail(orderId) {
  const data = await vip.request("/orders/" + orderId);
  return toPageOrder(data);
}

async function submitAfterSales(orderId, description, idempotencyKey) {
  return vip.request(
    "/orders/" + orderId + "/after-sales",
    { description: String(description || "").trim(), kind: "missing_item" },
    idempotencyKey
  );
}

module.exports = {
  mapStudentStatus,
  toPageOrder,
  fetchMyOrders,
  fetchOrderDetail,
  submitAfterSales,
  statusTag
};
