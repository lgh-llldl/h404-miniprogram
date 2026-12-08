const taste = require("../../utils/taste");
const { fmtTime } = require("../../utils/format");
const { statusPhrase } = require("../../utils/orderStatus");
const FLOW = [
  { key: "paid", label: "已支付" },
  { key: "cooking", label: "商家制作" },
  { key: "picked", label: "骑手取餐" },
  { key: "building", label: "进入楼栋" },
  { key: "delivered", label: "已送到床位" }
];

Page({
  data: {
    order: null,
    timeline: [],
    addressText: "",
    canAdvance: false,
    packsText: "",
    timeText: "",
    issueText: ""
  },
  onLoad(query) {
    this.orderId = query.id;
  },
  onShow() { this.load(); },
  load() {
    const orders = wx.getStorageSync("h404_orders") || [];
    const order = orders.find((o) => o.id === this.orderId);
    if (!order) {
      this.setData({ order: null });
      return;
    }
    const idx = FLOW.findIndex((f) => f.key === order.status);
    const timeline = FLOW.map((f, i) => ({ ...f, on: i <= idx }));
    const a = order.address || {};
    this.setData({
      order,
      timeline,
      addressText: `${a.dorm || ""} ${a.room || ""}室 ${a.bed || ""}`,
      canAdvance: idx >= 0 && idx < FLOW.length - 1,
      packsText: (order.packs || []).join(" · "),
      timeText: fmtTime(order.createdAt),
      phrase: statusPhrase(order.status, order.statusText)
    });
  },
  advance() {
    const orders = wx.getStorageSync("h404_orders") || [];
    const i = orders.findIndex((o) => o.id === this.orderId);
    if (i < 0) return;
    const idx = FLOW.findIndex((f) => f.key === orders[i].status);
    if (idx < 0 || idx >= FLOW.length - 1) return;
    orders[i].status = FLOW[idx + 1].key;
    orders[i].statusText = FLOW[idx + 1].label;
    wx.setStorageSync("h404_orders", orders);
    this.load();
  },
  onIssue(e) { this.setData({ issueText: e.detail.value }); },
  reportMissing() {
    const text = (this.data.issueText || "").trim();
    if (!text) {
      wx.showToast({ title: "请先说明少了什么", icon: "none" });
      return;
    }
    const tickets = wx.getStorageSync("h404_tickets") || [];
    tickets.unshift({
      id: "T" + Date.now(),
      orderId: this.orderId,
      text,
      createdAt: Date.now(),
      status: "open"
    });
    wx.setStorageSync("h404_tickets", tickets);
    this.setData({ issueText: "" });
    wx.showToast({ title: "已通知班长·少餐退补", icon: "none" });
  },
  copyInvite() {
    wx.setClipboardData({
      data: "H404 " + taste.hook + " · " + taste.priceHook + " · " + taste.line + " · 打开小程序再来一单"
    });
  },
  reorder() {
    const order = this.data.order;
    if (!order) return;
    getApp().saveCart((order.items || []).slice());
    if (order.address) getApp().saveAddress(order.address);
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); }
});
