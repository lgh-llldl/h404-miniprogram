const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { dorms } = require("../../data/dorms");
const { BED_PRESETS, previewPlace, missingField, normalizeRoom, normalizePhone } = require("../../utils/place");
const { addressExit } = require("../../utils/nav");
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
    const { dorms, next } = this.data;
    let dormIndex = Number(this.data.dormIndex);
    if (!dorms[dormIndex]) dormIndex = 0;
    const room = normalizeRoom(this.data.room);
    const bed = String(this.data.bed || "").trim();
    const phone = normalizePhone(this.data.phone);
    const why = missingField(room, bed, phone);
    if (why) {
      wx.showToast({ title: why, icon: "none" });
      return;
    }
    const address = { dorm: dorms[dormIndex], room: room, bed: bed, phone: phone };
    getApp().saveAddress(address);
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const prev = pages.length >= 2 ? pages[pages.length - 2] : null;
    const exit = addressExit(next, prev && prev.route);
    if (exit === "redirect") {
      wx.redirectTo({ url: "/pages/checkout/checkout" });
      return;
    }
    if (exit === "back") {
      wx.navigateBack();
      return;
    }
    wx.showToast({ title: "已保存 · " + taste.delivery, icon: "none" });
    setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/profile/profile" }) }), 400);
  }
});
