const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { dorms } = require("../../data/dorms");
Page({
  onShow(){ this.setData({ hoursText: statusText() }); },
  data: {
    hoursText: statusText(),
    dorms,
    dormIndex: 0,
    room: "",
    bed: "",
    phone: "",
    next: "",
    tasteLine: taste.line
  },
  onLoad(query) {
    this.setData({ next: query.next || "" });
    const saved = getApp().globalData.address;
    if (saved) {
      this.setData({
        dormIndex: Math.max(0, this.data.dorms.indexOf(saved.dorm)),
        room: saved.room || "",
        bed: saved.bed || "",
        phone: saved.phone || ""
      });
    }
  },
  pickDorm(e){ this.setData({ dormIndex: Number(e.currentTarget.dataset.index) }); },
  onDorm(e) {
    this.setData({ dormIndex: Number(e.detail.value) });
  },
  onRoom(e) {
    this.setData({ room: e.detail.value });
  },
  onBed(e) {
    this.setData({ bed: e.detail.value });
  },
  onPhone(e) {
    this.setData({ phone: e.detail.value });
  },
  save() {
    const { dorms, dormIndex, next } = this.data;
    const room = String(this.data.room || "").trim();
    const bed = String(this.data.bed || "").trim();
    const phone = String(this.data.phone || "").trim();
    if (!room || !bed || !phone) {
      wx.showToast({ title: "请填完整", icon: "none" });
      return;
    }
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: "手机号需11位", icon: "none" });
      return;
    }
    const address = { dorm: dorms[dormIndex], room, bed, phone };
    getApp().saveAddress(address);
    if (next === "checkout") {
      wx.redirectTo({ url: "/pages/checkout/checkout" });
    } else {
      wx.showToast({ title: "已保存 · " + taste.delivery, icon: "none" });
      setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/profile/profile" }) }), 400);
    }
  }
});
