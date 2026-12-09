const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { dorms } = require("../../data/dorms");
const { CAPTAIN_DUTIES, captainMissing } = require("../../utils/handoff");
const { normalizePhone } = require("../../utils/place");
const { shareCard } = require("../../utils/share");
const { fitToast } = require("../../utils/toast");
Page({
  data: {
    dorms,
    dormIndex: 0,
    bed: "",
    phone: "",
    why: "",
    duties: CAPTAIN_DUTIES,
    tasteLine: taste.line,
    tip: randomTip()
  },
  pick(e){ this.setData({ dormIndex: Number(e.currentTarget.dataset.index) }); },
  onBed(e){ this.setData({ bed: e.detail.value }); },
  onPhone(e){ this.setData({ phone: e.detail.value }); },
  onWhy(e){ this.setData({ why: e.detail.value }); },
  submit(){
    const { dorms, dormIndex } = this.data;
    const bed = String(this.data.bed || "").trim();
    const phone = normalizePhone(this.data.phone);
    const why = String(this.data.why || "").trim();
    const whyMissing = captainMissing(bed, phone);
    if (whyMissing) {
      wx.showToast({ title: whyMissing, icon: "none" });
      return;
    }
    const list = wx.getStorageSync("h404_captains") || [];
    list.unshift({ dorm: dorms[dormIndex], bed, phone, why, at: Date.now() });
    wx.setStorageSync("h404_captains", list);
    wx.showToast({ title: fitToast("已提交", "success"), icon: "success" });
    setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/play/play" }) }), 500);
  },
  onShareAppMessage(){
    return shareCard("captain");
  }
});
