const infoLink = require("../../utils/infoLink");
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
  goOrders() { infoLink(this, "/pages/orders/orders", { tab: true }); },
  goPrivacy() { infoLink(this, "/pages/privacy/privacy"); },
  goAgreement() { infoLink(this, "/pages/vip-agreement/vip-agreement"); },
  goHelp() { infoLink(this, "/pages/help/help"); },
  onShareAppMessage() { return { title: "H404 主体资质与投诉", path: "/pages/compliance/compliance" }; }
});
