const taste = require("../../utils/taste");
const { statusText, closedNotice } = require("../../utils/hours");
const { randomTip } = require("../../data/tips");
const { shareCard } = require("../../utils/share");
const { STUDENT_STEPS } = require("../../utils/handoff");
Page({
  data: {
    line: taste.line,
    hoursText: statusText(),
    closed: closedNotice(),
    tip: randomTip(),
    steps: STUDENT_STEPS,
    items: [
      { t: "当面交 · 不进柜", d: "床位核对后交接；进不了楼找楼长；禁挂车把手。" },
      { t: "酱料分装", d: "独立袋装，减少渗油串味。" },
      { t: "薯条分装保脆", d: "与热鸡分装，到床更脆。" },
      { t: "盒盖封口贴", d: "黄角易撕 · 可扫码复购 / 发群 UGC。" },
      { t: "冷热分袋", d: "饮料与炸物分袋，少结露。" }
    ]
  },
  onShow(){ this.setData({ hoursText: statusText(),
    closed: closedNotice(), tip: randomTip() }); },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goHelp(){ wx.navigateTo({ url: "/pages/help/help" }); },
  onShareAppMessage(){
    return shareCard("packaging");
  }
});
