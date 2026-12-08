const { buildFaqs } = require("../../data/faq");
const { shareCard } = require("../../utils/share");
Page({
  data: { faqs: buildFaqs() },
  onShow(){ this.setData({ faqs: buildFaqs() }); },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  goCoupons(){ wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  goMember(){ wx.switchTab({ url: "/pages/member/member" }); },
  onShareAppMessage(){ return shareCard("help"); }
});
