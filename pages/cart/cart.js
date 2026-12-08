const { calcTotal } = require("../../utils/cart");

Page({
  data: { cart: [], total: "0.00" },
  onShow() {
    this.sync();
  },
  sync() {
    const cart = getApp().globalData.cart || [];
    this.setData({ cart, total: calcTotal(cart).toFixed(2) });
  },
  change(e) {
    const { id, delta } = e.currentTarget.dataset;
    const app = getApp();
    let cart = app.globalData.cart.slice();
    const idx = cart.findIndex((x) => x.id === id);
    if (idx < 0) return;
    cart[idx].num += Number(delta);
    if (cart[idx].num <= 0) cart.splice(idx, 1);
    app.saveCart(cart);
    this.sync();
  },
  goMenu() {
    wx.switchTab({ url: "/pages/menu/menu" });
  },
  checkout() {
    wx.navigateTo({ url: "/pages/address/address?next=checkout" });
  }
});
