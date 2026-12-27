const compliance = require("../../data/compliance");

Page({
  data: {
    slots: compliance.operatorSlots(),
    configured: compliance.operatorConfigured(),
    pendingLabel: compliance.PENDING,
    filingNote: compliance.FILING_NOTE,
    serviceRules: compliance.SERVICE_RULES,
    complaintGuide: compliance.COMPLAINT_GUIDE
  },
  onShow() {
    this.setData({ slots: compliance.operatorSlots(), configured: compliance.operatorConfigured() });
  },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  goPrivacy() { wx.navigateTo({ url: "/pages/privacy/privacy" }); },
  goAgreement() { wx.navigateTo({ url: "/pages/vip-agreement/vip-agreement" }); },
  goHelp() { wx.navigateTo({ url: "/pages/help/help" }); },
  onShareAppMessage() { return { title: "H404 主体资质与投诉", path: "/pages/compliance/compliance" }; }
});
