const api = require("../utils/api");
const { stateInfo, shortId, formatAddress, copyText } = require("../utils/format");

const KEY_RUNNER_TOKEN = "h404_runner_token";

Page({
  data: {
    token: "runner",
    customToken: "",
    presets: ["runner", "runner2"],
    tab: "mine",
    myOrders: [],
    poolOrders: [],
    error: "",
    lastSync: ""
  },
  onLoad(query) {
    let token = "";
    if (query && query.token) {
      token = String(query.token).trim();
    } else {
      try { token = wx.getStorageSync(KEY_RUNNER_TOKEN) || ""; } catch (e) {}
    }
    if (!token) token = "runner";
    try { wx.setStorageSync(KEY_RUNNER_TOKEN, token); } catch (e) {}
    this.setData({ token, customToken: token });
  },
  onShow() {
    this.refresh();
    this.startPoll();
  },
  onHide() { this.stopPoll(); },
  onUnload() { this.stopPoll(); },
  onPullDownRefresh() {
    this.refresh().finally(() => wx.stopPullDownRefresh());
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
  switchRunner(e) {
    const token = String(e.currentTarget.dataset.token || "").trim();
    if (!token) return;
    this.applyToken(token);
  },
  onCustomToken(e) {
    this.setData({ customToken: e.detail.value });
  },
  loginCustom() {
    const token = String(this.data.customToken || "").trim();
    if (!token) return;
    this.applyToken(token);
  },
  applyToken(token) {
    this.setData({myOrders:[],poolOrders:[]});
    try { wx.setStorageSync(KEY_RUNNER_TOKEN, token); } catch (e) {}
    this.setData({ token, customToken: token, error: "" });
    this.refresh();
  },
  switchTab(e) {
    this.setData({ tab: e.currentTarget.dataset.tab });
  },
  decorateAssigned(o) {
    const info = stateInfo(o.state);
    const allAccepted = o.state !== "pending";
    const pickups = (o.pickups || []).map((p) => {
      const pi = stateInfo(p.state);
      const canPickup = allAccepted && p.state === "ready" && !p.picked;
      let btnLabel = "确认取餐";
      if (p.picked) btnLabel = "已取餐";
      else if (!allAccepted) btnLabel = "等全店接单";
      else if (p.state !== "ready") btnLabel = "待出餐";
      return {
        ...p,
        stateLabel: p.picked ? "已取餐" : pi.label,
        stateTone: p.picked ? "ok" : pi.tone,
        canPickup,
        btnLabel
      };
    });
    return {
      ...o,
      shortId: shortId(o.id),
      stateLabel: info.label,
      stateTone: info.tone,
      addressText: formatAddress(o.address),
      phone: (o.address && o.address.phone) || "",
      allAccepted,
      canDeliver: o.state === "delivering",
      pickups
    };
  },
  decoratePool(o) {
    const pickups = (o.pickups || []).map((p) => {
      const pi = stateInfo(p.state);
      return {
        ...p,
        stateLabel: p.picked ? "已取餐" : pi.label,
        stateTone: p.picked ? "ok" : pi.tone
      };
    });
    return {
      ...o,
      shortId: shortId(o.id),
      pickups
    };
  },
  refresh() {
    const token = this.data.token;
    return Promise.all([
      api.request({ method: "GET", path: "/orders", token }),
      api.request({path:"/me",token})
    ]).then(([rows,me]) => {
      if (token !== this.data.token) return;
      if (me.role !== "runner") throw {status:403};
      const list = Array.isArray(rows) ? rows.slice().reverse() : [];
      const myOrders = list.filter((o) => !!o.address).map((o) => this.decorateAssigned(o));
      const poolOrders = list.filter((o) => !o.address).map((o) => this.decoratePool(o));
      const now = new Date();
      const pad = (n) => (n < 10 ? "0" + n : String(n));
      this.setData({
        myOrders,
        poolOrders,
        error: "",
        lastSync: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      });
    }).catch((err) => {
      this.setData({ error: api.errorMessage(err) });
    });
  },
  tickEvents() {
    this.refresh();
  },
  pickupStore(e) {
    const id = e.currentTarget.dataset.id;
    const store = e.currentTarget.dataset.store;
    const can = e.currentTarget.dataset.can;
    if (!can) return;
    api.request({
      method: "POST",
      path: `/orders/${id}/pickup`,
      data: { store },
      token: this.data.token
    }).then(() => {
      wx.showToast({ title: "已取餐", icon: "success" });
      return this.refresh();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
      this.refresh();
    });
  },
  deliverOrder(e) {
    const id = e.currentTarget.dataset.id;
    api.request({
      method: "POST",
      path: `/orders/${id}/deliver`,
      data: {},
      token: this.data.token
    }).then(() => {
      wx.showToast({ title: "已确认送达", icon: "success" });
      return this.refresh();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
      this.refresh();
    });
  },
  copyInfo(e) {
    copyText(e.currentTarget.dataset.text, e.currentTarget.dataset.label || "");
  },
  goHub() {
    wx.navigateTo({ url: "/demo/hub/index" });
  }
});
