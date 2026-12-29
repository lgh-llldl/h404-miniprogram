const infoLink = require("../../utils/infoLink");
const { buildFaqs } = require("../../data/faq");
const { tipAt, randomTip } = require("../../data/tips");
Page({
  data: { faqs: buildFaqs(), tip: tipAt(0) },
  onShow(){ this.setData({ faqs: buildFaqs(), tip: randomTip() }); },
  goMenu(){ infoLink(this, "/pages/menu/menu"); },
  goPackaging(){ infoLink(this, "/pages/packaging/packaging"); },
  goCoupons(){ infoLink(this, "/pages/coupons/coupons"); },
  goMember(){ infoLink(this, "/pages/member/member"); },
  goPrivacy(){ infoLink(this, "/pages/privacy/privacy"); },
  goVipAgreement(){ infoLink(this, "/pages/vip-agreement/vip-agreement"); },
  goCompliance(){ infoLink(this, "/pages/compliance/compliance"); },
  onShareAppMessage(){ return { title: "H404 宿舍专送常见问题", path: "/pages/help/help" }; }
});
