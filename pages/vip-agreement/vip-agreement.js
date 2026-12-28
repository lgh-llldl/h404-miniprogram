const infoLink = require("../../utils/infoLink");
const compliance = require("../../data/compliance");
const { plans } = require("../../data/vip-config");

Page({
  data: {
    title: compliance.MEMBERSHIP_AGREEMENT.title,
    intro: compliance.MEMBERSHIP_AGREEMENT.intro,
    sections: compliance.MEMBERSHIP_AGREEMENT.sections,
    filingNote: compliance.MEMBERSHIP_AGREEMENT.filingNote,
    channel: "",
    focusName: "",
    plans: [plans.hot_food, plans.convenience].map((p) => ({
      channel: p.channel, name: p.name, price: p.price, days: p.days
    }))
  },
  onLoad(query) {
    const channel = query && (query.channel === "convenience" || query.channel === "hot_food") ? query.channel : "";
    this.setData({ channel, focusName: channel ? plans[channel].name : "" });
  },
  goPrivacy() { infoLink(this, "/pages/privacy/privacy"); },
  goCompliance() { infoLink(this, "/pages/compliance/compliance"); },
  onShareAppMessage() { return { title: "H404 付费会员服务协议", path: "/pages/vip-agreement/vip-agreement" }; }
});
