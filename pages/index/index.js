const { categories } = require("../../data/menu");
Page({
  goPlay(){ wx.switchTab({ url: "/pages/play/play" }); },
  data: { highlights: [], dormText: "未绑定宿舍床位 · 点此设置" },
  onShow() {
    const a = getApp().globalData.address;
    this.setData({ dormText: a ? `${a.dorm} · ${a.room}室 · ${a.bed}` : "未绑定宿舍床位 · 点此设置" });
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }

    const wed = categories.find((c) => c.id === "hot") || categories[0];
    this.setData({ highlights: (wed && wed.foods) || [] });
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  goMember() { wx.navigateTo({ url: "/pages/member/member" }); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address" }); }
});
