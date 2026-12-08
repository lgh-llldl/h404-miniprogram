const taste = require("../../utils/taste");
const { calcTotal, changeQty } = require("../../utils/cart");

Page({
  data: { cart: [], total: "0.00", tasteLine: taste.line },
  onShow() { this.sync(); },
  sync() {
    const cart = (getApp().globalData.cart || []).map((i) => ({
      ...i,
      cartKey: i.cartKey || i.id,
      packsText: (i.packs || []).join(" · ")
    }));
    this.setData({ cart, total: calcTotal(cart).toFixed(2) });
  },
  onQty(e) {
    const key = e.currentTarget.dataset.key;
    const delta = e.detail.delta;
    const app = getApp();
    const cart = changeQty(app.globalData.cart.slice(), key, delta);
    app.saveCart(cart);
    this.sync();
  },
  change(e) {
    const { key, delta } = e.currentTarget.dataset;
    const app = getApp();
    const cart = changeQty(app.globalData.cart.slice(), key, Number(delta));
    app.saveCart(cart);
    this.sync();
  },
  clearCart() {
    getApp().saveCart([]);
    this.sync();
  },
  goMenu() {
    wx.navigateTo({ url: "/pages/menu/menu" });
  },
  checkout() {
    const a = getApp().globalData.address;
    if (!a) {
      wx.navigateTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  }
});
