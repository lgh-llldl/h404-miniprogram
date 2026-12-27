const { isStoreLine } = require("../../utils/cart");
const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { fmtTime } = require("../../utils/format");
const { statusPhrase, progressSteps, progressHint, missingOrderCopy } = require("../../utils/orderStatus");
const { placeLine } = require("../../utils/place");
const { startReorder } = require("../../utils/reorder");
const { fitToast } = require("../../utils/toast");
const orderApi = require("../../utils/orderApi");
const messageApi = require("../../utils/messageApi");
const vip = require("../../utils/vip");

Page({
  data: {
    tip: randomTip(),
    order: null,
    timeline: [],
    addressText: "",
    packsText: "",
    timeText: "",
    issueText: "",
    hint: "",
    afterSales: [],
    unreadMessages: 0,
    submitting: false,
    loadError: "",
    missingTitle: missingOrderCopy().title,
    missingSub: missingOrderCopy().sub
  },
  onLoad(query) {
    this.orderId = query.id;
  },
  onShow() { this.load(); this.loadUnreadMessages(); },
  async loadUnreadMessages() {
    try {
      const res = await messageApi.fetchMessages();
      this.setData({ unreadMessages: res.unreadCount || 0 });
    } catch (e) {}
  },
  goMessages() {
    wx.navigateTo({ url: "/pages/messages/messages" });
  },
  previewProof() {
    const url = this.data.order && this.data.order.resolvedProofUrl;
    if (!url) return;
    wx.previewImage({ current: url, urls: [url] });
  },
  async load() {
    const seq = this._seq = (this._seq || 0) + 1;
    if (!this.orderId) {
      const missing = missingOrderCopy();
      this._order = null;
      this.setData({ order: null, missingTitle: missing.title, missingSub: missing.sub, loadError: "" });
      return;
    }
    try {
      const order = await orderApi.fetchOrderDetail(this.orderId);
      if (this._seq !== seq) return;
      if (!order) {
        this._order = null;
        const missing = missingOrderCopy();
        this.setData({ order: null, missingTitle: missing.title, missingSub: missing.sub, loadError: "" });
        return;
      }
      const timeline = progressSteps(order.status);
      const items = (order.items || []).map((item, index) => Object.assign({}, item, {
        storeSpec: isStoreLine(item) ? (item.packs || []).join(" · ") : "",
        lineKey: (item.cartKey || item.id || "line") + "#" + index
      }));
      const resolvedProofUrl = await require("../../utils/privateProof")(order.deliveryProofUrl);
      if (this._seq !== seq) return;
      this._order = order;
      this.setData({
        order: Object.assign({}, order, { items: items, resolvedProofUrl }),
        timeline,
        addressText: placeLine(order.address),
        hint: progressHint(order.status),
        packsText: (order.packs || []).join(" · "),
        timeText: fmtTime(order.createdAt),
        phrase: statusPhrase(order.status, order.statusText),
        afterSales: order.afterSales || [],
        loadError: ""
      });
    } catch (e) {
      if (this._seq !== seq) return;
      this._order = null;
      const missing = missingOrderCopy();
      this.setData({
        order: null,
        missingTitle: missing.title,
        missingSub: missing.sub,
        loadError: e.message || "加载失败"
      });
    }
  },
  onIssue(e) { this.setData({ issueText: e.detail.value }); },
  async reportMissing() {
    if (this._submitLock || this.data.submitting) return;
    const text = (this.data.issueText || "").trim();
    if (!text) {
      wx.showToast({ title: fitToast("先写少了什么", "none"), icon: "none" });
      return;
    }
    this._submitLock = true;
    this.setData({ submitting: true });
    if (!this._afterKey) this._afterKey = "as-" + this.orderId + "-" + Date.now();
    try {
      await orderApi.submitAfterSales(this.orderId, text, this._afterKey);
      this._afterKey = null;
      this.setData({ issueText: "" });
      wx.showToast({ title: fitToast("已记下，班长会看", "none"), icon: "none" });
      await this.load();
    } catch (err) {
      if (err.code === "AFTER_SALES_EXISTS") {
        this._afterKey = null;
        wx.showToast({ title: fitToast("该单已有售后", "none"), icon: "none" });
        await this.load();
      } else {
        wx.showToast({ title: fitToast(err.message || "提交失败", "none"), icon: "none" });
      }
    } finally {
      this._submitLock = false;
      this.setData({ submitting: false });
    }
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
