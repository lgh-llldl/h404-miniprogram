const proofBatch = require("../../utils/proofBatch");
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
  onUnload() { proofBatch.clear(this); },
  onShow() { this.load(); this.loadUnreadMessages(); },
  async loadUnreadMessages() {
    const seq = this._seq;
    try {
      const res = await messageApi.fetchMessages();
      if (seq !== this._seq || !proofBatch.current(this,this._proofBatch)) return;
      this.setData({ unreadMessages: res.unreadCount || 0 });
    } catch (e) {}
  },
  goMessages() {
    wx.navigateTo({ url: "/pages/messages/messages" });
  },
  previewProof() {
    const url = this.data.order && this.data.order.resolvedProofUrl;
    if (!proofBatch.current(this,this._proofBatch) || !url) return;
    wx.previewImage({ current: url, urls: [url] });
  },
  async load() {
    const batch = await proofBatch.begin(this);
    const valid = () => proofBatch.current(this,batch);
    if (!valid()) return;
    if (!this.orderId) {
      const missing = missingOrderCopy();
      this._order = null;
      this.setData({ order: null, missingTitle: missing.title, missingSub: missing.sub, loadError: "" });
      return;
    }
    try {
      const order = await orderApi.fetchOrderDetail(this.orderId);
      if (!valid()) return;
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
      const resolvedProofUrl = await require("../../utils/privateProof")(order.deliveryProofUrl,batch);
      if (!valid()) return;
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
      if (!valid()) return;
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
  resetIssue() {
    this._submitLock = null;
    this._afterKey = null;
    this.setData({ issueText: "", submitting: false });
  },
  onIssue(e) {
    if (!this.data.order || this._submitLock) return;
    this.setData({ issueText: e.detail.value }); },
  async reportMissing() {
    if (!this.data.order || !proofBatch.current(this,this._proofBatch) || this._submitLock || this.data.submitting) return;
    const text = (this.data.issueText || "").trim();
    if (!text) {
      wx.showToast({ title: fitToast("先写少了什么", "none"), icon: "none" });
      return;
    }
    const request = {};
    this._submitLock = request;
    const active = () => this._submitLock === request && proofBatch.current(this,this._proofBatch);
    this.setData({ submitting: true });
    if (!this._afterKey) this._afterKey = "as-" + this.orderId + "-" + Date.now();
    try {
      await orderApi.submitAfterSales(this.orderId, text, this._afterKey);
      if (!active()) return;
      this._afterKey = null;
      this.setData({ issueText: "" });
      wx.showToast({ title: fitToast("已记下，班长会看", "none"), icon: "none" });
      await this.load();
    } catch (err) {
      if (!active()) return;
      if (err.code === "AFTER_SALES_EXISTS") {
        this._afterKey = null;
        wx.showToast({ title: fitToast("该单已有售后", "none"), icon: "none" });
        await this.load();
      } else {
        wx.showToast({ title: fitToast(err.message || "提交失败", "none"), icon: "none" });
      }
    } finally {
      if (this._submitLock === request) {
        this._submitLock = null;
        this.setData({ submitting: false });
      }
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
