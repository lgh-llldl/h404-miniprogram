Page({
  data: { orderCount: 0, couponCount: 3, taskCount: 0 },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 4 });
    }
    const orders = wx.getStorageSync("h404_orders") || [];
    const tasks = wx.getStorageSync("h404_tasks") || {};
    this.setData({
      orderCount: orders.length,
      taskCount: Object.keys(tasks).filter((k) => tasks[k]).length
    });
  },
  goPlay() { wx.switchTab({ url: "/pages/play/play" }); },
  goMember() { wx.switchTab({ url: "/pages/member/member" }); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address" }); },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  goTickets() {
    const tickets = wx.getStorageSync("h404_tickets") || [];
    if (!tickets.length) {
      wx.showToast({ title: "暂无退补记录", icon: "none" });
      return;
    }
    const text = tickets.slice(0, 5).map((t) => t.orderId + ": " + t.text).join("\n");
    wx.showModal({ title: "少餐退补", content: text, showCancel: false });
  }
});
