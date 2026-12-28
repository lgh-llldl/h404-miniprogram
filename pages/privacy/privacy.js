const infoLink = require("../../utils/infoLink");
const compliance = require("../../data/compliance");

Page({
  data: {
    title: compliance.PRIVACY_POLICY.title,
    intro: compliance.PRIVACY_POLICY.intro,
    sections: compliance.PRIVACY_POLICY.sections,
    filingNote: compliance.FILING_NOTE
  },
  goCompliance() { infoLink(this, "/pages/compliance/compliance"); },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  onShareAppMessage() { return { title: "H404 隐私政策", path: "/pages/privacy/privacy" }; }
});
