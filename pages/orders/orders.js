const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { fmtTime } = require("../../utils/format");
Page({
  data: { orders: [], list: [], filter: "all", tasteLine: taste.line, hoursText: statusText() },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const orders = (wx.getStorageSync("h404_orders") || []).map((o) => ({
      ...o,
      summary: (o.items || []).map((i) => i.name).slice(0, 3).join(" · "),
      coupon: o.coupon || "",
      timeText: fmtTime(o.createdAt),
      tagClass: o.status === "delivered" ? "done" : "active"
    }));
    this.setData({ orders, hoursText: statusText() });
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
    this.setData({ list });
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
