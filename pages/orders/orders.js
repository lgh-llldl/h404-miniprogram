const taste = require("../../utils/taste"), { statusText } = require("../../utils/hours"), { fmtTime } = require("../../utils/format");
const { statusPhrase, statusTag, emptyListCopy } = require("../../utils/orderStatus"), { placeLine } = require("../../utils/place"), { startReorder } = require("../../utils/reorder");
const L = { unpaid: "待支付", pending: "待接单", accepted: "制作中", ready: "待取餐", delivering: "配送中", delivered: "已送达", refund_pending: "待退款", refunded: "已退款", cancelled: "已取消", rejected: "已拒单" };
const DONE = ["delivered", "refunded", "cancelled", "rejected"];
const ACCTS = [{ id: "customer", label: "顾客1" }, { id: "customer2", label: "顾客2" }, { id: "simulator", label: "跨店" }];
const S = (k, v) => { try { return v === undefined ? wx.getStorageSync(k) : wx.setStorageSync(k, v); } catch (e) { return ""; } };
const base = () => (S("h404_api_base") || "").replace(/\/+$/, "") || "http://127.0.0.1:4040";
const cur = (t, v) => { const m = S("h404_cursors") || {}; if (v === undefined) return Number(m[t]) || 0; m[t] = v; S("h404_cursors", m); };
Page({
  data: { orders: [], list: [], filter: "all", tasteLine: taste.line, hoursText: statusText(), emptyTitle: "还没有订单", emptySub: "点一单，当面交到床位", counts: { all: 0, active: 0, done: 0 }, account: "customer", accounts: ACCTS, online: false },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) this.getTabBar().setData({ selected: 3 });
    this.setData({ account: S("h404_customer_token") || "customer", hoursText: statusText() });
    this.refresh(); this.stopPoll(); this._t = setInterval(() => this.poll(), 3000);
  },
  onHide() { this.stopPoll(); }, onUnload() { this.stopPoll(); },
  onPullDownRefresh() { this.refresh(() => wx.stopPullDownRefresh()); },
  stopPoll() { if (this._t) { clearInterval(this._t); this._t = null; } },
  switchAccount(e) { const a = e.currentTarget.dataset.id; if (a) { S("h404_customer_token", a); this.commit([], false); this.setData({ account: a }); this.refresh(); } },
  req(p, d, ok, fail) {
    wx.request({ url: base() + p, method: d ? "POST" : "GET", header: { Authorization: "Bearer " + this.data.account, "Content-Type": "application/json" }, data: d || undefined,
      success: (r) => (r.statusCode === 200 ? ok(r.data) : fail && fail(r.statusCode)), fail: () => fail && fail(0) });
  },
  poll() {
    const a = this.data.account;
    this.req("/events?after=" + cur(a), null, (evs) => {
      if (Array.isArray(evs) && evs.length) { cur(a, evs.reduce((m, x) => Math.max(m, Number(x.seq) || 0), cur(a))); this.refresh(); }
      else if (!this.data.online) this.refresh();
    }, () => { if (this.data.online) this.setData({ online: false }); });
  },
  mapRemote(o) {
    const ps = o.parts || [], tks = o.tickets || [], isDone = DONE.indexOf(o.state) >= 0, ot = tks.filter((t) => t.state === "open").length;
    return {
      id: o.id, remote: 1, state: o.state, raw: o, isDone,
      cred: (o.simulation ? "跨店 #" : "单 #") + String(o.id).slice(-6).toUpperCase(),
      shopTitle: ps.length > 1 ? ps.map((p) => p.name).join("+") : ((ps[0] && ps[0].name) || "H404"),
      summary: ps.reduce((a, p) => a.concat(p.items || []), []).map((i) => i.name + "×" + i.qty).slice(0, 3).join(" · "),
      partsLine: ps.length > 1 ? ps.map((p) => p.name + ":" + (p.picked ? "已取" : (L[p.state] || p.state))).join(" / ") : "",
      bedText: o.address ? [o.address.area, o.address.dorm, o.address.bed].filter(Boolean).join(" · ") : "",
      runnerText: o.runner ? "骑手 " + o.runner : "",
      ticketBadge: tks.length ? (ot ? "售后(" + ot + ")" : "售后已回") : "",
      timeText: o.state === "unpaid" ? "待支付" : "联调中",
      total: ((o.payment && o.payment.amount ? o.payment.amount : 0) / 100).toFixed(2),
      phrase: L[o.state] || o.state, tagClass: isDone ? "done" : "active"
    };
  },
  mapLocal() {
    return (wx.getStorageSync("h404_orders") || []).map((o) => ({
      ...o, remote: 0, isDone: o.status === "delivered", shopTitle: "H404 宿舍专送",
      summary: (o.items || []).map((i) => i.name).slice(0, 3).join(" · "), coupon: o.coupon || "",
      timeText: fmtTime(o.createdAt), bedText: placeLine(o.address), phrase: statusPhrase(o.status, o.statusText), tagClass: statusTag(o.status)
    }));
  },
  refresh(done) {
    const a = this.data.account;
    this.req("/orders", null, (rows) => {
      if (a !== this.data.account) return;
      this.commit((Array.isArray(rows) ? rows : []).slice().reverse().map((o) => this.mapRemote(o)), true);
      if (done) done();
    }, () => { if (a === this.data.account) this.commit(a === "customer" ? this.mapLocal() : [], false); if (done) done(); });
  },
  commit(orders, online) {
    this.setData({ orders, counts: { all: orders.length, active: orders.filter((o) => !o.isDone).length, done: orders.filter((o) => o.isDone).length }, online, hoursText: statusText() });
    this.applyFilter(this.data.filter);
  },
  setFilter(e) { const f = e.currentTarget.dataset.f; this.setData({ filter: f }); this.applyFilter(f); },
  applyFilter(f) {
    const o = this.data.orders, list = f === "active" ? o.filter((x) => !x.isDone) : f === "done" ? o.filter((x) => x.isDone) : o, empty = emptyListCopy(f, o.length);
    this.setData({ list, emptyTitle: empty.title, emptySub: empty.sub });
  },
  open(e) { wx.navigateTo({ url: "/pages/order-detail/order-detail?id=" + e.currentTarget.dataset.id + "&token=" + this.data.account }); },
  payUnpaid(e) {
    const o = this.data.orders.find((x) => x.id === e.currentTarget.dataset.id);
    if (o && o.raw) this.req("/orders/" + o.id + "/notify", o.raw.payment, () => { wx.showToast({ title: "已付款", icon: "success" }); this.refresh(); }, () => wx.showToast({ title: "失败", icon: "none" }));
  },
  reorder(e) {
    const id = e.currentTarget.dataset.id, f = this.data.orders.find((x) => x.id === id);
    if (f && f.remote && f.raw) return startReorder({ items: (f.raw.parts || []).reduce((a, p) => a.concat((p.items || []).map((i) => ({ id: i.id, name: i.name, price: i.price / 100, num: i.qty, packs: [] }))), []) });
    startReorder((wx.getStorageSync("h404_orders") || []).find((o) => o.id === id));
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); },
  goHub() { wx.navigateTo({ url: "/demo/hub/index" }); }
});
