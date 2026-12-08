Page({
  data: { orders: [] },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }

    this.setData({ orders: wx.getStorageSync("h404_orders") || [] });
  },
  open(e) {
    wx.navigateTo({ url: "/pages/order-detail/order-detail?id=" + e.currentTarget.dataset.id });
  },
  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const orders = wx.getStorageSync("h404_orders") || [];
    const order = orders.find((o) => o.id === id);
    if (!order) return;
    getApp().saveCart(order.items.slice());
    if (order.address) getApp().saveAddress(order.address);
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  }
});
