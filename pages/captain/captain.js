const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { CAPTAIN_DUTIES } = require("../../utils/handoff");
const { shareCard } = require("../../utils/share");

Page({
  data: { duties: CAPTAIN_DUTIES, tasteLine: taste.line, tip: randomTip() },
  submit() {
    wx.showModal({
      title: "楼长招募",
      content: "线上报名暂未开放，目前仅供查看职责，无需提供电话或床位。",
      showCancel: false
    });
  },
  onShareAppMessage() {
    return shareCard("captain");
  }
});
