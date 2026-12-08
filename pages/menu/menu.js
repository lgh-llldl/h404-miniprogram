const { categories } = require("../../data/menu");
const { calcTotal, upsert } = require("../../utils/cart");

Page({
  data: { categories, active: 0, intoView: "foodtype0", count: 0, total: "0.00", dormText: "未绑定宿舍床位 · 点此设置" },
  onShow() {
    const a = getApp().globalData.address;
    this.setData({ dormText: a ? `${a.dorm} · ${a.room}室 · ${a.bed}` : "未绑定宿舍床位 · 点此设置" });
    this.refreshCart();
  },
  onNav(e) {
    const index = e.currentTarget.dataset.index;
    this.setData({ active: index, intoView: "foodtype" + index });
  },
  add(e) {
    const { id, name, price } = e.currentTarget.dataset;
    const app = getApp();
    const cart = upsert(app.globalData.cart.slice(), { id, name, price: Number(price) });
    app.saveCart(cart);
    this.refreshCart();
  },
  refreshCart() {
    const cart = getApp().globalData.cart || [];
    const count = cart.reduce((n, i) => n + i.num, 0);
    this.setData({ count, total: calcTotal(cart).toFixed(2) });
  },
  goCart() { wx.navigateTo({ url: "/pages/cart/cart" }); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address" }); }
});
