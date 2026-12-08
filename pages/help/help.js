const { buildFaqs } = require("../../data/faq");
Page({
  data: { faqs: buildFaqs() },
  onShow(){ this.setData({ faqs: buildFaqs() }); },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  onShareAppMessage(){ return { title: "H404 宿舍专送常见问题", path: "/pages/help/help" }; }
});
