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
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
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
      address,
      codeId,
      bound: view.bound,
      place: view.place,
      title: view.title,
      sub: view.sub,
      phoneText: view.phoneText,
      steps: view.steps,
      lastCred: orders[0] ? (orders[0].cred || orders[0].id) : ""
    });
    this.paintQr();
  },
  onReady() {
    this.paintQr();
  },
  paintQr() {
    const payload = this._payload || ("H404|" + (this.data.codeId || "BED"));
    const that = this;
    setTimeout(() => {
      drawBedQr("bedQr", payload, that, (src) => {
        if (src) that.setData({ qrImage: src });
      });
    }, 80);
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  copyCode() {
    wx.setClipboardData({ data: copyText(this.data.codeId, this.data.place) });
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
