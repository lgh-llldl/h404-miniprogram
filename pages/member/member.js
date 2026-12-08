const taste = require("../../utils/taste");
const { drawBedQr } = require("../../utils/qrdraw");
const { shareCard } = require("../../utils/share");

Page({
  data: { address: null, codeId: "----", maskPhone: "", lastCred: "", tasteLine: taste.line, qrImage: "" },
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
    const phone = (address && address.phone) || "";
    const orders = wx.getStorageSync("h404_orders") || [];
    this._payload = "H404|" + codeId + "|" + (address ? (address.dorm + "-" + address.room + "-" + address.bed) : "UNBOUND");
    this.setData({
      address,
      codeId,
      maskPhone: phone ? phone.slice(-4) : "",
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
    wx.setClipboardData({
      data: "H404床位码 " + this.data.codeId + (this.data.address ? (" " + this.data.address.dorm + this.data.address.room + this.data.address.bed) : "")
    });
  },
  onShareAppMessage() {
    const a = this.data.address;
    const place = a && a.dorm ? a.dorm + " " + a.room + "室 " + a.bed : "";
    return shareCard("bed", { place: place });
  },
  brighten() {
    wx.setScreenBrightness({
      value: 1,
      fail: () => wx.showToast({ title: "请手动调高亮度", icon: "none" })
    });
    wx.showToast({ title: "已尽量调亮", icon: "none" });
  }
});
