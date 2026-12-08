const taste = require("../../utils/taste");
const { dorms } = require("../../data/dorms");
const { CAPTAIN_DUTIES, captainMissing } = require("../../utils/handoff");
Page({
  data: {
    dorms,
    dormIndex: 0,
    bed: "",
    phone: "",
    why: "",
    duties: CAPTAIN_DUTIES,
    tasteLine: taste.line
  },
  pick(e){ this.setData({ dormIndex: Number(e.currentTarget.dataset.index) }); },
  onBed(e){ this.setData({ bed: e.detail.value }); },
  onPhone(e){ this.setData({ phone: e.detail.value }); },
  onWhy(e){ this.setData({ why: e.detail.value }); },
  submit(){
    const { dorms, dormIndex } = this.data;
    const bed = String(this.data.bed || "").trim();
    const phone = String(this.data.phone || "").trim();
    const why = String(this.data.why || "").trim();
    const whyMissing = captainMissing(bed, phone);
    if (whyMissing) {
      wx.showToast({ title: whyMissing, icon: "none" });
      return;
    }
    const list = wx.getStorageSync("h404_captains") || [];
    list.unshift({ dorm: dorms[dormIndex], bed, phone, why, at: Date.now() });
    wx.setStorageSync("h404_captains", list);
    wx.showToast({ title: "已提交意向", icon: "success" });
    setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/play/play" }) }), 500);
  },
  onShareAppMessage(){
    return { title: "招募宿舍楼长 · H404 当面交", path: "/pages/captain/captain" };
  }
});
