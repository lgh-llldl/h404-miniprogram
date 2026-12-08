const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { fmtTime } = require("../../utils/format");
const { statusPhrase, statusTag, emptyListCopy } = require("../../utils/orderStatus");
Page({
  data: { orders: [], list: [], filter: "all", tasteLine: taste.line, hoursText: statusText(), emptyTitle: "还没有订单", emptySub: "点一单，当面交到床位" },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const orders = (wx.getStorageSync("h404_orders") || []).map((o) => ({
      ...o,
      summary: (o.items || []).map((i) => i.name).slice(0, 3).join(" · "),
      coupon: o.coupon || "",
      timeText: fmtTime(o.createdAt),
      phrase: statusPhrase(o.status, o.statusText),
      tagClass: statusTag(o.status)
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
    const empty = emptyListCopy(f, orders.length);
    this.setData({ list, emptyTitle: empty.title, emptySub: empty.sub });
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
