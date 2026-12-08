const taste = require("../../utils/taste");
Page({
  data: {
    line: taste.line,
    items: [
      { t: "当面交 · 不进柜", d: "床位核对后交接；进不了楼找楼长。" },
      { t: "酱料分装", d: "独立袋装，减少渗油串味。" },
      { t: "薯条分装保脆", d: "与热鸡分装，到床更脆。" },
      { t: "盒盖封口贴", d: "黄角易撕 · 可扫码复购。" }
    ]
  },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); }
});
