const { buildFaqs } = require("../../data/faq");
Page({
  data: { faqs: buildFaqs() },
  onShow(){ this.setData({ faqs: buildFaqs() }); },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); }
});
