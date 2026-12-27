const { plans } = require("../../data/vip-config");
const vip = require("../../utils/vip");

Page({
  data: { plan: plans.hot_food, agreed: false, loading: true, paying: false, message: "", account: "" },
  onLoad(query) {
    this.setData({ plan: query.channel === "convenience" ? plans.convenience : plans.hot_food });
  },
  async onShow() {
    if (this.data.paying || this._attempt || this.data.success) return;
    this.setData({ loading: true, error: "" });
    try {
      const res = await vip.request("/membership/me");
      const member = res.items.find(m => m.channel === this.data.plan.channel);
      this.setData({ account: res.account, loading: false, active: member.active, expiry: vip.chinaTime(member.expiresAt) });
    } catch (err) {
      this.setData({ error: err.message, loading: false });
    }
  },
  toggle() {
    if (!this.data.paying && !this._attempt) this.setData({ agreed: !this.data.agreed });
  },
  openAgreement() { vip.agreement(this.data.plan); },
  openPrivacy() { wx.navigateTo({ url: "/pages/privacy/privacy" }); },
  back() {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/vip/vip?channel=" + this.data.plan.channel }) });
  },
  async pay() {
    const { agreed, plan, paying, loading, error, active, success } = this.data;
    if (paying || loading || active || success || error) return;
    if (!agreed) return wx.showToast({ title: "请先阅读并同意协议", icon: "none" });
    this.setData({ paying: true, message: "" });
    try {
      const result = await vip.pay(this, { channel: plan.channel, passId: plan.passId, agreed }, plan.priceFen);
      if (result.status === "succeeded") {
        this.setData({ success: true });
        wx.showModal({ title: "开通成功", content: plan.name + "已生效，模拟交易未实际扣款。",
          showCancel: false, confirmText: "查看权益", success: () => this.back() });
      } else this.setData({ message: vip.outcome(result.status) });
    } catch (err) {
      this.setData({ message: err.message, active: err.code === "MEMBER_ALREADY_ACTIVE" });
    } finally {
      this.setData({ paying: false, pending: !!this._attempt });
    }
  }
});
