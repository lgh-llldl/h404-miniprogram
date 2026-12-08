const { calcTotal } = require("../../utils/cart");

Page({
  data: {
    cart: [],
    total: "0.00",
    addressText: "",
    note: ""
  },
  onShow() {
    const app = getApp();
    const cart = (app.globalData.cart || []).map((i) => ({
      ...i,
      line: (i.price * i.num).toFixed(2)
    }));
    const a = app.globalData.address;
    if (!a) {
      wx.redirectTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    this.setData({
      cart,
      total: calcTotal(app.globalData.cart).toFixed(2),
      addressText: `${a.dorm} ${a.room}室 ${a.bed} · ${a.phone}`
    });
  },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  onNote(e) {
    this.setData({ note: e.detail.value });
  },
  pay() {
    const app = getApp();
    const order = {
      id: "H" + Date.now(),
      items: app.globalData.cart.slice(),
      address: app.globalData.address,
      note: this.data.note,
      total: this.data.total,
      status: "paid",
      statusText: "已支付",
      createdAt: Date.now(),
      cred: "D" + String(Date.now()).slice(-6)
    };
    const orders = wx.getStorageSync("h404_orders") || [];
    orders.unshift(order);
    wx.setStorageSync("h404_orders", orders);
    app.saveCart([]);
    wx.redirectTo({ url: "/pages/order-detail/order-detail?id=" + order.id });
  }
});
