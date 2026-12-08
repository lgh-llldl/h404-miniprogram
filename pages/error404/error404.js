const taste = require("../../utils/taste");
const { randomTip } = require("../../data/tips");
Page({
  data: {
    tip: taste.hook + "也别慌 · 回首页点桶 · " + taste.delivery,
    dormTip: randomTip()
  },
  onShow(){ this.setData({ dormTip: randomTip() }); },
  goHome() { wx.switchTab({ url: "/pages/index/index" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  onShareAppMessage(){ return { title: "H404 宿舍专送", path: "/pages/index/index" }; }
});
