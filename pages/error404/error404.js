const infoLink = require("../../utils/infoLink");
const taste = require("../../utils/taste");
const { randomTip } = require("../../data/tips");
Page({
  data: {
    tip: taste.hook + "也别慌 · 回首页点桶 · " + taste.delivery,
    dormTip: randomTip()
  },
  onShow(){ this.setData({ dormTip: randomTip() }); },
  goHome() { infoLink(this, "/pages/index/index", { tab: true }); },
  goPackaging(){ infoLink(this, "/pages/packaging/packaging"); },
  onShareAppMessage(){ return { title: "H404 宿舍专送", path: "/pages/index/index" }; }
});
