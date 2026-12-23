const { isStoreLine } = require("../../utils/cart");
const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { fmtTime } = require("../../utils/format");
const { statusPhrase, progressSteps, nextStatus, progressHint, missingOrderCopy, repeatTicket } = require("../../utils/orderStatus");
const { placeLine } = require("../../utils/place");
const { startReorder } = require("../../utils/reorder");
const { fitToast } = require("../../utils/toast");

Page({
  data: {
    tip: randomTip(),
    order: null,
    timeline: [],
    addressText: "",
    canAdvance: false,
    packsText: "",
    timeText: "",
    issueText: "",
    hint: "",
    missingTitle: missingOrderCopy().title,
    missingSub: missingOrderCopy().sub
  },
  onLoad(query) {
    this.orderId = query.id;
  },
  onShow() { this.load(); },
  load() {
    const orders = wx.getStorageSync("h404_orders") || [];
    const order = orders.find((o) => o.id === this.orderId);
    if (!order) {
      this._order = null;
      const missing = missingOrderCopy();
      this.setData({ order: null, missingTitle: missing.title, missingSub: missing.sub });
      return;
    }
    const timeline = progressSteps(order.status);
    const items = (order.items || []).map((item, index) => Object.assign({}, item, {
      storeSpec: isStoreLine(item) ? (item.packs || []).join(" · ") : "",
      lineKey: (item.cartKey || item.id || "line") + "#" + index
    }));
    this._order = order;
    this.setData({
      order: Object.assign({}, order, { items: items }),
      timeline,
      addressText: placeLine(order.address),
      canAdvance: !!nextStatus(order.status),
      hint: progressHint(order.status),
      packsText: (order.packs || []).join(" · "),
      timeText: fmtTime(order.createdAt),
      phrase: statusPhrase(order.status, order.statusText)
    });
  },
  advance() {
    const orders = wx.getStorageSync("h404_orders") || [];
    const i = orders.findIndex((o) => o.id === this.orderId);
    if (i < 0) return;
    const next = nextStatus(orders[i].status);
    if (!next) return;
    orders[i].status = next;
    orders[i].statusText = statusPhrase(next);
    wx.setStorageSync("h404_orders", orders);
    this.load();
  },
  onIssue(e) { this.setData({ issueText: e.detail.value }); },
  reportMissing() {
    const text = (this.data.issueText || "").trim();
    if (!text) {
      wx.showToast({ title: fitToast("先写少了什么", "none"), icon: "none" });
      return;
    }
    const tickets = wx.getStorageSync("h404_tickets") || [];
    const next = { orderId: this.orderId, text: text, createdAt: Date.now() };
    if (repeatTicket(tickets[0], next, next.createdAt)) {
      wx.showToast({ title: fitToast("刚刚记过了", "none"), icon: "none" });
      return;
    }
    tickets.unshift({
      id: "T" + next.createdAt,
      orderId: next.orderId,
      text: next.text,
      createdAt: next.createdAt,
      status: "open"
    });
    wx.setStorageSync("h404_tickets", tickets);
    this.setData({ issueText: "" });
    wx.showToast({ title: fitToast("已记下，班长会看", "none"), icon: "none" });
  },
  copyInvite() {
    wx.setClipboardData({
      data: "H404 " + taste.hook + " · " + taste.priceHook + " · " + taste.line + " · 打开小程序再来一单"
    });
  },
  reorder() {
    startReorder(this._order || this.data.order);
  },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); }
});
