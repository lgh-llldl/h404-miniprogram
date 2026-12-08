const taste = require("../../utils/taste");
const { changeQty } = require("../../utils/cart");
const { getSelected } = require("../../data/coupons");
const { quote } = require("../../utils/quote");

Page({
  data: {
    cart: [],
    total: "0.00",
    payText: "0.00",
    subtotalText: "0.00",
    off: 0,
    offText: "0.00",
    count: 0,
    giftText: "",
    couponLine: "未选券 · 去看看",
    addressText: "未绑定床位 · 结算前要填",
    tasteLine: taste.line
  },
  onShow() { this.sync(); },
  sync() {
    const app = getApp();
    const raw = app.globalData.cart || [];
    const cart = raw.map((i) => ({
      ...i,
      cartKey: i.cartKey || i.id,
      packsText: (i.packs || []).join(" · "),
      line: (Number(i.price) * Number(i.num)).toFixed(2)
    }));
    const selected = getSelected();
    const q = quote({ items: raw, coupon: selected, weekday: new Date().getDay() });
    const a = app.globalData.address;
    this.setData({
      cart,
      total: q.payText,
      payText: q.payText,
      subtotalText: q.subtotalText,
      off: q.off,
      offText: q.offText,
      count: q.count,
      giftText: q.gift,
      couponLine: selected ? selected.title + " · " + q.couponReason : "未选券 · 去看看",
      addressText: a ? a.dorm + " " + a.room + "室 " + a.bed : "未绑定床位 · 结算前要填"
    });
  },
  onQty(e) {
    const key = e.currentTarget.dataset.key;
    const delta = e.detail.delta;
    const app = getApp();
    const cart = changeQty(app.globalData.cart.slice(), key, delta);
    app.saveCart(cart);
    this.sync();
  },
  confirmClear() {
    const that = this;
    wx.showModal({
      title: "清空已选",
      content: "袋子里的餐会全部移除",
      confirmText: "清空",
      success(res) {
        if (!res.confirm) return;
        getApp().saveCart([]);
        that.sync();
      }
    });
  },
  goMenu() {
    wx.navigateTo({ url: "/pages/menu/menu" });
  },
  goGoods(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/goods/goods?id=" + id });
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  goCoupons() {
    wx.navigateTo({ url: "/pages/coupons/coupons?from=cart" });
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
