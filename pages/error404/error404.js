const taste = require("../../utils/taste");
Page({
  data: { tip: taste.hook + "也别慌 · 回首页点桶 · 当面交送到床" },
  goHome() { wx.switchTab({ url: "/pages/index/index" }); }
});
