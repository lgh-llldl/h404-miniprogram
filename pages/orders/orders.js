const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { fmtTime } = require("../../utils/format");
const STATUS_LABEL = {
  paid: "已支付",
  cooking: "商家制作",
  picked: "骑手取餐",
  building: "进入楼栋",
  delivered: "已送到床位"
};

function bedLine(address) {
  const a = address || {};
  let room = a.room ? String(a.room).trim() : "";
  if (room && !room.endsWith("室")) room += "室";
  const parts = [a.dorm, room, a.bed].map((x) => String(x || "").trim()).filter(Boolean);
  return parts.join(" ");
}

Page({
  data: {
    orders: [],
    list: [],
    filter: "all",
    tasteLine: taste.line,
    hoursText: statusText(),
    emptyTitle: "还没有订单",
    emptyHint: "去点一桶崩溃？" + taste.line + " 送到床位",
    counts: { all: 0, active: 0, done: 0 }
  },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const orders = (wx.getStorageSync("h404_orders") || []).map((o) => ({
      ...o,
      summary: (o.items || []).map((i) => i.name).slice(0, 3).join(" · "),
      coupon: o.coupon || "",
      timeText: fmtTime(o.createdAt),
      bedText: bedLine(o.address),
      statusText: o.statusText || STATUS_LABEL[o.status] || "已支付",
      tagClass: o.status === "delivered" ? "done" : "active"
    }));
    const counts = {
      all: orders.length,
      active: orders.filter((o) => o.status !== "delivered").length,
      done: orders.filter((o) => o.status === "delivered").length
    };
    this.setData({ orders, counts, hoursText: statusText() });
    this.applyFilter(this.data.filter);
  },
  setFilter(e) {
    const f = e.currentTarget.dataset.f;
    this.setData({ filter: f });
    this.applyFilter(f);
  },
  applyFilter(f) {
    const orders = this.data.orders;
    let list = orders;
    if (f === "active") list = orders.filter((o) => o.status !== "delivered");
    if (f === "done") list = orders.filter((o) => o.status === "delivered");
    let emptyTitle = "还没有订单";
    let emptyHint = "去点一桶崩溃？" + taste.line + " 送到床位";
    if (orders.length && f === "active") {
      emptyTitle = "没有进行中的订单";
      emptyHint = "已送到床位的单在「已送达」";
    } else if (orders.length && f === "done") {
      emptyTitle = "还没有送到床位的订单";
      emptyHint = "进行中的单在「进行中」";
    }
    this.setData({ list, emptyTitle, emptyHint });
  },
  open(e) {
    wx.navigateTo({ url: "/pages/order-detail/order-detail?id=" + e.currentTarget.dataset.id });
  },
  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const order = (wx.getStorageSync("h404_orders") || []).find((o) => o.id === id);
    if (!order) return;
    getApp().saveCart((order.items || []).slice());
    if (order.address) getApp().saveAddress(order.address);
    wx.showToast({ title: "已带入结算", icon: "none" });
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); }
});
