const taste = require("../../utils/taste");
const { drawBedQr } = require("../../utils/qrdraw");
const { maskPhone } = require("../../utils/format");
const { shareCard } = require("../../utils/share");

Page({
  data: {
    address: null,
    codeId: "----",
    maskedPhone: "",
    lastCred: "",
    tasteLine: taste.line,
    qrImage: "",
    spotlight: false,
    steps: [
      "骑手到门口先别挂，可能是隐私号",
      "把这页床位码亮给他看，或读下面的号码",
      "核对寝室和床位后当面拿走，不进柜"
    ]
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
    const phone = (address && address.phone) || "";
    const orders = wx.getStorageSync("h404_orders") || [];
    this._payload = "H404|" + codeId + "|" + (address ? (address.dorm + "-" + address.room + "-" + address.bed) : "UNBOUND");
    this.setData({
      address,
      codeId,
      maskedPhone: phone ? maskPhone(phone) : "",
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
    const a = this.data.address;
    const place = a ? " " + a.dorm + a.room + "室" + a.bed : "";
    wx.setClipboardData({
      data: "H404床位核对 " + this.data.codeId + place + " · 当面交不进柜"
    });
  },
  onShareAppMessage() {
    const a = this.data.address;
    return shareCard("bed", {
      bound: !!a,
      place: a ? a.dorm + " " + a.room + "室 " + a.bed : ""
    });
  },
  raiseBrightness(silent) {
    wx.setScreenBrightness({
      value: 1,
      fail: () => {
        if (!silent) wx.showToast({ title: "请手动把亮度拉满", icon: "none" });
      },
      success: () => {
        if (!silent) wx.showToast({ title: "已把亮度拉高", icon: "none" });
      }
    });
  },
  brighten() {
    this.raiseBrightness(false);
  },
  toggleSpot() {
    const spotlight = !this.data.spotlight;
    this.setData({ spotlight });
    wx.setNavigationBarColor({
      frontColor: "#ffffff",
      backgroundColor: spotlight ? "#000000" : "#111111",
      fail() {}
    });
    if (spotlight) this.raiseBrightness(true);
  }
});
