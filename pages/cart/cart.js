const taste = require("../../utils/taste");
const { storeOnly, calcTotal, calcCount, changeQty } = require("../../utils/cart");
const { isOpen, closedNotice, emptyCartGuide } = require("../../utils/hours");
const { toMenu } = require("../../utils/nav");

Page({
  data: {
    cart: [],
    total: "0.00",
    tasteLine: taste.line,
    count: 0,
    guideTitle: "",
    guideLines: [],
    guideCta: "去点餐",
    shopOpen: true,
    closedBanner: "",
    needBed: false
  },
  onShow() { this.sync(); },
  sync() {
    const cart = (getApp().globalData.cart || []).map((i) => ({
      ...i,
      cartKey: i.cartKey || i.id,
      packsText: (i.packs || []).join(" · ")
    }));
    const guide = emptyCartGuide(isOpen());
    const notice = closedNotice();
    this.setData({
      cart,
      storeOnly: storeOnly(cart),
      total: calcTotal(cart).toFixed(2),
      count: calcCount(cart),
      guideTitle: guide.title,
      guideLines: guide.lines,
      guideCta: guide.cta,
      shopOpen: notice.open,
      closedBanner: notice.open ? "" : notice.content,
      needBed: !getApp().globalData.address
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
  change(e) {
    const { key, delta } = e.currentTarget.dataset;
    const app = getApp();
    const cart = changeQty(app.globalData.cart.slice(), key, Number(delta));
    app.saveCart(cart);
    this.sync();
  },
  clearCart() {
    const that = this;
    wx.showModal({
      title: "清空袋子",
      content: "已选的餐会全部拿掉",
      confirmText: "清空",
      success(res) {
        if (!res.confirm) return;
        getApp().saveCart([]);
        that.sync();
      }
    });
  },
  goMenu() {
    if (this.data.storeOnly) return wx.navigateTo({ url: "/pages/store/store" });
    toMenu();
  },
  goBed() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  checkout() {
    const notice = closedNotice();
    if (!notice.open) {
      wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
      return;
    }
    const a = getApp().globalData.address;
    if (!a) {
      wx.navigateTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  }
});
