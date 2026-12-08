Page({
  goPlay(){ wx.switchTab({ url: "/pages/play/play" }); },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 4 });
    }
  },

  goMember() {
    wx.navigateTo({ url: "/pages/member/member" });
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  goCoupons() {
    wx.navigateTo({ url: "/pages/coupons/coupons" });
  },
  goOrders() {
    wx.switchTab({ url: "/pages/orders/orders" });
  }
});
