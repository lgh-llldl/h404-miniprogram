Page({
  data: { address: null, codeId: "----", maskPhone: "" },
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
    this.setData({
      address,
      codeId,
      maskPhone: phone ? phone.slice(-4) : ""
    });
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  copyCode() {
    wx.setClipboardData({ data: "H404床位码 " + this.data.codeId + (this.data.address ? (" " + this.data.address.dorm + this.data.address.room + this.data.address.bed) : "") });
  },
  brighten() {
    wx.setScreenBrightness({
      value: 1,
      fail: () => wx.showToast({ title: "请手动调高亮度", icon: "none" })
    });
    wx.showToast({ title: "已尽量调亮", icon: "none" });
  }
});
