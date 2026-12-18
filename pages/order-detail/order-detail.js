const { randomTip } = require("../../data/tips"), taste = require("../../utils/taste"), { fmtTime, maskPhone } = require("../../utils/format");
const { statusPhrase, progressSteps, nextStatus, progressHint, missingOrderCopy, repeatTicket } = require("../../utils/orderStatus");
const { placeLine } = require("../../utils/place"), { startReorder } = require("../../utils/reorder"), { fitToast } = require("../../utils/toast");
const L = { unpaid: "待支付", pending: "待接单", accepted: "制作中", ready: "已出餐", delivering: "配送中", delivered: "已交床位", refund_pending: "待退款", refunded: "已退款", cancelled: "已取消", rejected: "已拒单" };
const FLOW = ["pending", "accepted", "ready", "delivering", "delivered"], REASONS = [{ kind: "wrong", label: "错餐" }, { kind: "missing", label: "漏餐" }, { kind: "overtime", label: "超时" }];
const S = (k, v) => { try { return v === undefined ? wx.getStorageSync(k) : wx.setStorageSync(k, v); } catch (e) { return ""; } };
const base = () => (S("h404_api_base") || "").replace(/\/+$/, "") || "http://127.0.0.1:4040";
const tl = (s) => (s === "refund_pending" || s === "refunded")
  ? [{ key: "p", label: "已付款", on: true }, { key: "r", label: "门店拒单", on: true }, { key: "f", label: s === "refunded" ? "已退款" : "待退款", on: s === "refunded" }]
  : FLOW.map((k, i) => ({ key: k, label: L[k], on: FLOW.indexOf(s) >= 0 && i <= FLOW.indexOf(s) }));
const hintOf = (o) => o.state === "unpaid" ? "请完成模拟微信支付"
  : o.state === "pending" ? ("等待 " + ((o.parts || []).filter((p) => p.state === "pending").map((p) => p.name).join("、") || "门店") + " 接单")
  : o.state === "accepted" ? "制作中，出餐后取餐" : o.state === "ready" ? (o.runner ? "待骑手 " + o.runner + " 取餐" : "已出餐待指派")
  : o.state === "delivering" ? (o.runner || "骑手") + " 配送中" : o.state === "delivered" ? "已交到床位"
  : o.state === "refund_pending" ? "待财务退款" : o.state === "refunded" ? "已全额退款" : "处理中";
Page({
  data: { tip: randomTip(), order: null, isRemote: false, timeline: [], addressText: "", canAdvance: false, packsText: "", timeText: "", issueText: "", reasons: REASONS, selectedKind: "missing", tickets: [], hint: "", missingTitle: missingOrderCopy().title, missingSub: missingOrderCopy().sub },
  onLoad(q) { this.orderId = q.id || ""; this.account = q.token || S("h404_customer_token") || "customer"; },
  onShow() { this.load(); this.stopPoll(); this._t = setInterval(() => this.poll(), 3000); },
  onHide() { this.stopPoll(); }, onUnload() { this.stopPoll(); },
  onPullDownRefresh() { this.load(() => wx.stopPullDownRefresh()); },
  stopPoll() { if (this._t) { clearInterval(this._t); this._t = null; } },
  req(p, d, ok, fail) {
    wx.request({ url: base() + p, method: d ? "POST" : "GET", header: { Authorization: "Bearer " + this.account, "Content-Type": "application/json" }, data: d || undefined,
      success: (r) => (r.statusCode === 200 ? ok(r.data) : fail && fail(r.statusCode)), fail: () => fail && fail(0) });
  },
  poll() { this.load(); },
  load(done) {
    if (!this.orderId) { this.loadLocal(); return done && done(); }
    this.req("/orders/" + this.orderId, null, (o) => { this.applyRemote(o); if (done) done(); }, () => { this.loadLocal(); if (done) done(); });
  },
  applyRemote(o) {
    const a = o.address || {}, pm = { unpaid: "待支付", paid: "已支付", refunded: "已退款" };
    this._order = o;
    this.setData({
      isRemote: true,
      order: {
        id: o.id, cred: (o.simulation ? "跨店 #" : "凭证 #") + String(o.id).slice(-6).toUpperCase(),
        state: o.state, simulation: !!o.simulation, runner: o.runner || "", payment: o.payment,
        payText: pm[o.payment && o.payment.state] || "已支付", total: ((o.payment && o.payment.amount ? o.payment.amount : 0) / 100).toFixed(2),
        parts: (o.parts || []).map((p) => ({
          ...p, stateText: p.picked ? "已取餐" : (L[p.state] || p.state), amountYuan: ((Number(p.amount) || 0) / 100).toFixed(2),
          items: (p.items || []).map((it, i) => ({ ...it, lineKey: (it.id || "i") + "#" + i, lineYuan: (((Number(it.price) || 0) * (Number(it.qty) || 0)) / 100).toFixed(2) }))
        }))
      },
      timeline: tl(o.state), addressText: [a.area, a.dorm, a.bed].filter(Boolean).join(" · ") + (a.phone ? " · " + maskPhone(a.phone) : ""),
      canAdvance: false, hint: hintOf(o), phrase: L[o.state] || o.state,
      tickets: (o.tickets || []).map((t) => ({ ...t, kindLabel: t.kind === "wrong" ? "错餐" : t.kind === "missing" ? "漏餐" : "超时" })),
      timeText: o.simulation ? "跨店模拟" : "联调订单"
    });
  },
  loadLocal() {
    const o = this.account === "customer" && (wx.getStorageSync("h404_orders") || []).find((x) => x.id === this.orderId);
    if (!o) { this._order = null; const m = missingOrderCopy(); return this.setData({ isRemote: false, order: null, missingTitle: m.title, missingSub: m.sub }); }
    this._order = o;
    this.setData({
      isRemote: false, order: { ...o, items: (o.items || []).map((it, i) => ({ ...it, lineKey: (it.cartKey || it.id || "l") + "#" + i })) },
      timeline: progressSteps(o.status), addressText: placeLine(o.address), canAdvance: !!nextStatus(o.status),
      hint: progressHint(o.status), packsText: (o.packs || []).join(" · "), timeText: fmtTime(o.createdAt),
      phrase: statusPhrase(o.status, o.statusText), tickets: []
    });
  },
  confirmPay() {
    if (this.data.isRemote && this.data.order && this.data.order.payment)
      this.req("/orders/" + this.orderId + "/notify", this.data.order.payment, (o) => { wx.showToast({ title: "已支付", icon: "success" }); this.applyRemote(o); }, () => wx.showToast({ title: "失败", icon: "none" }));
  },
  advance() {
    if (this.data.isRemote) return;
    const os = wx.getStorageSync("h404_orders") || [], i = os.findIndex((x) => x.id === this.orderId);
    if (i < 0) return; const nx = nextStatus(os[i].status); if (!nx) return;
    os[i].status = nx; os[i].statusText = statusPhrase(nx); wx.setStorageSync("h404_orders", os); this.loadLocal();
  },
  pickReason(e) { this.setData({ selectedKind: e.currentTarget.dataset.kind }); },
  onIssue(e) { this.setData({ issueText: e.detail.value }); },
  reportMissing() {
    if (this.data.isRemote) return this.req("/orders/" + this.orderId + "/report", { kind: this.data.selectedKind, note: this.data.issueText.trim() || undefined },
      (o) => { this.setData({ issueText: "" }); this.applyRemote(o); wx.showToast({ title: "已提交售后", icon: "success" }); },
      (c) => wx.showToast({ title: c === 400 ? "未支付不可售后" : "提交失败", icon: "none" }));
    const text = (this.data.issueText || "").trim();
    if (!text) return wx.showToast({ title: fitToast("先写少了什么", "none"), icon: "none" });
    const ts = wx.getStorageSync("h404_tickets") || [], nx = { orderId: this.orderId, text, createdAt: Date.now() };
    if (repeatTicket(ts[0], nx, nx.createdAt)) return wx.showToast({ title: fitToast("刚刚记过了", "none"), icon: "none" });
    ts.unshift({ id: "T" + nx.createdAt, orderId: nx.orderId, text: nx.text, createdAt: nx.createdAt, status: "open" });
    wx.setStorageSync("h404_tickets", ts); this.setData({ issueText: "" });
    wx.showToast({ title: fitToast("已记下，班长会看", "none"), icon: "none" });
  },
  copyId() { if (this.orderId) wx.setClipboardData({ data: this.orderId }); },
  copyInvite() { wx.setClipboardData({ data: "H404 " + taste.hook + " · " + taste.priceHook + " · " + taste.line + " · 打开小程序再来一单" }); },
  reorder() {
    if (this.data.isRemote && this._order) return startReorder({ items: (this._order.parts || []).reduce((a, p) => a.concat((p.items || []).map((i) => ({ id: i.id, name: i.name, price: i.price / 100, num: i.qty, packs: [] }))), []) });
    startReorder(this._order || this.data.order);
  },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); }
});
