const { plans } = require("../../data/vip-config");
const vip = require("../../utils/vip");

Page({
  data: {
    tabs: [plans.hot_food, plans.convenience], plan: plans.hot_food,
    states: {}, current: {}, loading: true, error: "", active: []
  },
  onLoad(query) {
    const plan = query.channel === "convenience" ? plans.convenience : plans.hot_food;
    this.setData({ plan, ...vip.identity() });
  },
  onShow() { this._opening = false; this._hidden = false; return this.refresh(); },
  onHide() { this._hidden = true; clearTimeout(this._timer); },
  onUnload() { this._closed = true; clearTimeout(this._timer); },
  async refresh() {
    const seq = this._seq = (this._seq || 0) + 1;
    clearTimeout(this._timer);
    this.setData({ loading: true, error: "" });
    try {
      const res = await vip.request("/membership/me");
      if (seq !== this._seq || this._closed) return;
      const states = {};
      const active = [];
      let delay = Infinity;
      res.items.forEach(m => {
        const row = { ...m, name: plans[m.channel].name, expiry: vip.chinaTime(m.expiresAt) };
        if (m.active) {
          active.push(row);
          delay = Math.min(delay, Date.parse(m.expiresAt) - Date.parse(res.serverTime));
        }
        if (m.status === "pending_payment") row.waiting = "待付款";
        if (m.status === "refund_pending") row.waiting = "售后审核中";
        states[m.channel] = row;
      });
      if (this.data.tabs.some(tab => !states[tab.channel])) throw new Error("会员状态不完整，请重试");
      this.setData({ active, states, current: states[this.data.plan.channel], loading: false, loaded: true });
      if (res.items.some(m => m.status === "pending_payment")) delay = Math.min(delay, 60000);
      if (!this._hidden && delay !== Infinity) {
        this._timer = setTimeout(() => this.refresh(), Math.max(1000, Math.min(3600000, delay + 100)));
      }
    } catch (e) {
      if (!this._closed && seq === this._seq) this.setData({ loading: false, loaded: false, error: e.message || "查询失败，请重试", active: [], states: {}, current: {} });
    }
  },
  select(e) {
    const channel = e.currentTarget.dataset.channel;
    this.setData({ plan: plans[channel], current: this.data.states[channel] || {} });
  },
  openAgreement() { vip.agreement(this.data.plan); },
  openPrivacy() { wx.navigateTo({ url: "/pages/privacy/privacy" }); },
  openCompliance() { wx.navigateTo({ url: "/pages/compliance/compliance" }); },
  openConfirm() {
    const { loading, error, current, plan } = this.data;
    if (loading || this._opening) return;
    if (error) return this.refresh();
    if (!current.waiting && (current.active || !current.channel)) return;
    this._opening = true;
    const fail = () => {
      this._opening = false;
      wx.showToast({ title: "打开失败，请重试", icon: "none" });
    };
    if (current.waiting) return wx.switchTab({ url: "/pages/orders/orders", fail });
    wx.navigateTo({ url: "/pages/vip-confirm/vip-confirm?channel=" + plan.channel, fail });
  }
});
