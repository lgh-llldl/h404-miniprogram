const taste = require("../../utils/taste");
const { statusText, closedNotice } = require("../../utils/hours");
const { randomTip } = require("../../data/tips");
const { shareCard } = require("../../utils/share");
const { STUDENT_STEPS, CAPTAIN_DUTIES } = require("../../utils/handoff");
const { PACK_ITEMS } = require("../../data/packCopy");
Page({
  data: {
    line: taste.line,
    hoursText: statusText(),
    closed: closedNotice(),
    tip: randomTip(),
    steps: STUDENT_STEPS,
    duties: CAPTAIN_DUTIES,
    items: PACK_ITEMS
  },
  onShow(){ this.setData({ hoursText: statusText(),
    closed: closedNotice(), tip: randomTip() }); },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goHelp(){ wx.navigateTo({ url: "/pages/help/help" }); },
  goCaptain(){ wx.navigateTo({ url: "/pages/captain/captain" }); },
  onShareAppMessage(){
    return shareCard("packaging");
  }
});
