const taste = require("../../utils/taste");
Page({
  data: { tip: taste.hook + "也别慌 · 回首页点桶 · " + taste.delivery },
  goHome() { wx.switchTab({ url: "/pages/index/index" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); }
});
