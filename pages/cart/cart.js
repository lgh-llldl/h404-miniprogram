const { usableAddress } = require("../../utils/bedAddress");
const taste = require("../../utils/taste");
const { storeOnly, calcTotal, calcCount, changeQty } = require("../../utils/cart");
const { isOpen, closedNotice, emptyCartGuide } = require("../../utils/hours");
const infoLink = require("../../utils/infoLink");
const { menuBackDelta } = require("../../utils/nav");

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
  onShow() { this._opening = false; this.sync(); },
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
      needBed: !usableAddress(getApp().globalData.address)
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
    if (this._followingLink || this._clearing || this._opening || !this.data.count) return;
    this._clearing = true;
    const that = this;
    wx.showModal({
      title: "清空袋子",
      content: "已选的餐会全部拿掉",
      confirmText: "清空",
      fail: () => { this._clearing = false; },
      success(res) {
        that._clearing = false;
        if (!res.confirm) return;
        getApp().saveCart([]);
        that.sync();
      }
    });
  },
  goMenu() {
    if (this._clearing || this._opening) return;
    const stack = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    if (this.data.storeOnly) return infoLink(this, "/pages/store/store", { keepPage: true });
    infoLink(this, "/pages/menu/menu", { back: menuBackDelta(stack.map(p => p.route)), keepPage: true });
  },
  goBed() {
    if (!this._opening) infoLink(this, "/pages/address/address", { keepPage: true });
  },
  checkout() {
    if (this._followingLink || this._clearing || this._opening || !this.data.count) return;
    const notice = closedNotice();
    if (!notice.open) {
      wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
      return;
    }
    this._opening = true;
    wx.navigateTo({
      url: usableAddress(getApp().globalData.address) ? "/pages/checkout/checkout" : "/pages/address/address?next=checkout",
      fail: () => {
        this._opening = false;
        wx.showToast({ title: "打开失败，请重试", icon: "none" });
      }
    });
  }
});
