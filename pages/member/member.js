const infoLink = require("../../utils/infoLink");
const taste = require("../../utils/taste");
const { drawBedQr } = require("../../utils/qrdraw");
const { shareCard } = require("../../utils/share");
const { bedCodeView, copyText } = require("../../utils/bedCode");
const { fitToast } = require("../../utils/toast");

Page({
  data: {
    address: null,
    codeId: "----",
    bound: false,
    place: "",
    title: "先绑定床位",
    sub: "没有床位，骑手对不上寝室",
    phoneText: "",
    steps: [],
    lastCred: "",
    tasteLine: taste.line,
    qrImage: ""
  },
  onShow() {
    const address = getApp().globalData.address;
    let codeId = wx.getStorageSync("h404_bed_code");
    if (!codeId) {
      codeId = "B" + String(Date.now()).slice(-8);
      wx.setStorageSync("h404_bed_code", codeId);
    }
    const view = bedCodeView(address, address && address.phone);
    const orders = wx.getStorageSync("h404_orders") || [];
    this._payload = "H404|" + codeId + "|" + (view.bound ? view.place : "UNBOUND");
    this.setData({
      qrImage: "", address,
      codeId,
      bound: view.bound,
      place: view.place,
      title: view.title,
      sub: view.sub,
      phoneText: view.phoneText,
      steps: view.steps,
      lastOrderNo: orders[0] ? (orders[0].orderNo || orders[0].id || "") : ""
    });
    if (this._ready) this.paintQr();
  },
  onHide() { this._paint = null; },
  onUnload() { this._paint = null; },
  onReady() {
    this._ready = true;
    this.paintQr();
  },
  paintQr() {
    const payload = this._payload || ("H404|" + (this.data.codeId || "BED"));
    const token = this._paint = {};
    drawBedQr("bedQr", payload, this, src => {
      if (token === this._paint) this.setData({ qrImage: src || "" });
    });
  },
  goAddress() {
    infoLink(this, "/pages/address/address");
  },
  copyCode() {
    wx.setClipboardData({ data: copyText(this.data.codeId, this.data.place),
      fail: () => wx.showToast({ title: "复制失败，请重试", icon: "none" }) });
  },
  onShareAppMessage() {
    return shareCard("bed", { place: this.data.place });
  },
  brighten() {
    wx.setScreenBrightness({
      value: 1,
      success: () => wx.showToast({ title: fitToast("已调亮", "success"), icon: "success" }),
      fail: () => wx.showToast({ title: fitToast("请手动把亮度拉满", "none"), icon: "none" })
    });
  }
});
