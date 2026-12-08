const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { dorms } = require("../../data/dorms");
const { BED_PRESETS, previewPlace, missingField } = require("../../utils/place");
Page({
  onShow(){ this.setData({ hoursText: statusText(), tip: randomTip() }); },
  data: {
    hoursText: statusText(), tip: randomTip(),
    dorms,
    beds: BED_PRESETS,
    dormIndex: 0,
    room: "",
    bed: "",
    phone: "",
    next: "",
    placePreview: "",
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
        phone: saved.phone || "",
        placePreview: previewPlace(saved.dorm, saved.room, saved.bed)
      });
    }
  },
  paint(patch) {
    const next = Object.assign({}, this.data, patch);
    const placePreview = previewPlace(this.data.dorms[next.dormIndex], next.room, next.bed);
    this.setData(Object.assign({}, patch, { placePreview }));
  },
  pickDorm(e){ this.paint({ dormIndex: Number(e.currentTarget.dataset.index) }); },
  pickBed(e){ this.paint({ bed: e.currentTarget.dataset.bed }); },
  onDorm(e) {
    this.paint({ dormIndex: Number(e.detail.value) });
  },
  onRoom(e) {
    this.paint({ room: e.detail.value });
  },
  onBed(e) {
    this.paint({ bed: e.detail.value });
  },
  onPhone(e) {
    this.setData({ phone: e.detail.value });
  },
  save() {
    const { dorms, dormIndex, next } = this.data;
    const room = String(this.data.room || "").trim();
    const bed = String(this.data.bed || "").trim();
    const phone = String(this.data.phone || "").trim();
    const why = missingField(room, bed, phone);
    if (why) {
      wx.showToast({ title: why, icon: "none" });
      return;
    }
    const address = {
      dorm: dorms[dormIndex],
      room: String(room).trim(),
      bed: String(bed).trim(),
      phone: String(phone).trim()
    };
    getApp().saveAddress(address);
    if (next === "checkout") {
      wx.redirectTo({ url: "/pages/checkout/checkout" });
    } else {
      wx.showToast({ title: "已保存 · " + taste.delivery, icon: "none" });
      setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/profile/profile" }) }), 400);
    }
  }
});
