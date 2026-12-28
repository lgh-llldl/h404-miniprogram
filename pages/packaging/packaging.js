const infoLink = require("../../utils/infoLink");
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
  goMenu(){ infoLink(this, "/pages/menu/menu"); },
  goHelp(){ infoLink(this, "/pages/help/help"); },
  goCaptain(){ infoLink(this, "/pages/captain/captain"); },
  onShareAppMessage(){
    return shareCard("packaging");
  }
});
