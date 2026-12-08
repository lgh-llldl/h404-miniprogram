const { buildFaqs } = require("../../data/faq");
const { randomTip } = require("../../data/tips");
Page({
  data: { faqs: buildFaqs(), tip: randomTip() },
  onShow(){ this.setData({ faqs: buildFaqs(), tip: randomTip() }); },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  onShareAppMessage(){ return { title: "H404 宿舍专送常见问题", path: "/pages/help/help" }; }
});
