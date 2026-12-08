Page({
  data: { address: null },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }

    this.setData({ address: getApp().globalData.address });
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  }
});
