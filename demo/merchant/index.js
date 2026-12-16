const api = require("../utils/api");
const { stateInfo, fenToYuan, shortId, copyText } = require("../utils/format");

const PRESET_ACCOUNTS = [
  { token: "merchant1", label: "merchant1 · 炸鸡店", store: "s1" },
  { token: "merchant2", label: "merchant2 · 披萨店", store: "s2" },
  { token: "merchant3", label: "merchant3 · 小吃店", store: "s3" }
];
const KEY_MERCHANT_TOKEN = "h404_merchant_token";

Page({
  data: {
    token: "merchant1",
    customToken: "",
    presets: PRESET_ACCOUNTS,
    staffList: [],
    storeTitle: "炸鸡店",
    storeOpen: true,
    filter: "pending",
    counts: { pending: 0, accepted: 0, ready: 0, all: 0 },
    parts: [],
    viewParts: [],
    alertText: "",
    error: "",
    busyId: "",
    lastSync: ""
  },
  onLoad(query) {
    let token = "";
    if (query && query.token) {
      token = String(query.token).trim();
    } else {
      try { token = wx.getStorageSync(KEY_MERCHANT_TOKEN) || ""; } catch (e) {}
    }
    if (!token) token = "merchant1";
    try { wx.setStorageSync(KEY_MERCHANT_TOKEN, token); } catch (e) {}
    this.setData({ token, customToken: token });
  },
  onShow() {
    this.setData({ staffList: api.getStaffList() });
    this.fullReload();
    this.startPoll();
  },
  onHide() { this.stopPoll(); },
  onUnload() { this.stopPoll(); },
  onPullDownRefresh() {
    this.fullReload().finally(() => wx.stopPullDownRefresh());
  },
  startPoll() {
    this.stopPoll();
    this._timer = setInterval(() => this.tickEvents(), 3000);
  },
  stopPoll() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  },
  switchAccount(e) {
    const token = String(e.currentTarget.dataset.token || "").trim();
    if (!token) return;
    this.applyToken(token);
  },
  onCustomToken(e) {
    this.setData({ customToken: e.detail.value });
  },
  loginCustom() {
    const token = String(this.data.customToken || "").trim();
    if (!token) {
      wx.showToast({ title: "请输入员工 Token", icon: "none" });
      return;
    }
    this.applyToken(token);
  },
  applyToken(token) {
    this.setData({parts:[],viewParts:[],storeTitle:"",counts:{}});
    try { wx.setStorageSync(KEY_MERCHANT_TOKEN, token); } catch (e) {}
    this.setData({ token, customToken: token, alertText: "", error: "" });
    this.fullReload();
  },
  setFilter(e) {
    const filter = e.currentTarget.dataset.f;
    this.setData({ filter });
    this.applyFilter(filter, this.data.parts);
  },
  applyFilter(filter, parts) {
    const list = filter === "all" ? parts : parts.filter((p) => p.state === filter);
    this.setData({ viewParts: list });
  },
  decoratePart(p) {
    const info = stateInfo(p.state);
    const items = (p.items || []).map((it) => ({
      ...it,
      unitYuan: fenToYuan(it.price),
      lineYuan: fenToYuan((Number(it.price) || 0) * (Number(it.qty) || 0))
    }));
    return {
      ...p,
      shortId: shortId(p.id),
      amountYuan: fenToYuan(p.amount),
      stateLabel: p.picked && p.state === "ready" ? "已出餐 · 骑手已取" : info.label,
      stateTone: info.tone,
      items
    };
  },
  fullReload() {
    const token = this.data.token;
    return Promise.all([
      api.request({ method: "GET", path: "/orders", token }),
      api.request({ method: "GET", path: "/catalog", token }).catch(() => null),
      api.request({ path: "/me", token })
    ]).then(([rawParts, catalog, me]) => {
      if (token !== this.data.token) return;
      if (me.role !== "merchant") throw {status:403};
      const parts = (Array.isArray(rawParts) ? rawParts : []).slice().reverse().map((p) => this.decoratePart(p));
      const counts = {
        pending: parts.filter((p) => p.state === "pending").length,
        accepted: parts.filter((p) => p.state === "accepted").length,
        ready: parts.filter((p) => p.state === "ready").length,
        all: parts.length
      };
      const store = catalog && catalog.stores.find(s => s.id === me.store);
      const now = new Date();
      const pad = (n) => (n < 10 ? "0" + n : String(n));
      this.setData({
        parts,
        counts,
        storeTitle: store ? store.name : me.store,
        storeOpen: !!store && store.open,
        error: "",
        lastSync: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      });
      this.applyFilter(this.data.filter, parts);
    }).catch((err) => {
      this.setData({ error: api.errorMessage(err) });
    });
  },
  tickEvents() {
    const token = this.data.token;
    api.pollEvents(token).then((events) => {
      if (token !== this.data.token) return;
      return this.fullReload().then(() => {
      if (token !== this.data.token) return;
      const needAccept = events.some(ev => ev.type === "accept_required" &&
        this.data.parts.some(p => p.id === ev.id && p.state === "pending"));
      if (needAccept) {
        try { wx.vibrateShort({ type: "medium" }); } catch (e) {}
        this.setData({ alertText: "收到新支付子单，请及时接单" });
      }
      });
    }).catch(() => {});
  },
  dismissAlert() {
    this.setData({ alertText: "" });
  },
  doAction(partId, action) {
    if (this.data.busyId) return;
    this.setData({ busyId: partId });
    api.request({
      method: "POST",
      path: `/orders/${partId}/${action}`,
      data: {},
      token: this.data.token
    }).then(() => {
      const msg = action === "accept" ? "已接单" : action === "ready" ? "已标记出餐" : "已拒单";
      wx.showToast({ title: msg, icon: "success" });
      if (action === "accept") this.setData({ alertText: "" });
      return this.fullReload();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
      this.fullReload();
    }).finally(() => {
      this.setData({ busyId: "" });
    });
  },
  acceptPart(e) {
    this.doAction(e.currentTarget.dataset.id, "accept");
  },
  readyPart(e) {
    this.doAction(e.currentTarget.dataset.id, "ready");
  },
  rejectPart(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: "确认拒单？",
      content: "按当前策略，任意门店拒单会取消整笔主单并进入待退款流程。",
      confirmText: "确认拒单",
      confirmColor: "#e10613",
      success: (res) => {
        if (res.confirm) this.doAction(id, "reject");
      }
    });
  },
  copyId(e) {
    copyText(e.currentTarget.dataset.id, "子单 ID");
  },
  goHub() {
    wx.navigateTo({ url: "/demo/hub/index" });
  }
});
