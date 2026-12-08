const taste = require("../../utils/taste");
const { listCoupons, COUPONS, annotate } = require("../../data/coupons");
const { calcTotal } = require("../../utils/cart");
const { round2 } = require("../../utils/format");
const { shareCard } = require("../../utils/share");

Page({
  data: { coupons: [], from: "", selectedId: "", usableNow: 0, tasteLine: taste.line },
  onLoad(q) {
    this._from = (q && q.from) || "";
    this.setData({ from: this._from });
  },
  _origin() {
    return this._from || (this.options && this.options.from) || this.data.from || "";
  },
  _fromCheckout() {
    return this._origin() === "checkout";
  },
  _returnToCaller() {
    const from = this._origin();
    return from === "checkout" || from === "cart" || from === "menu";
  },
  _applyAndBack() {
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const prev = pages[pages.length - 2];
    if (prev && typeof prev.syncCoupon === "function") prev.syncCoupon();
    else if (prev && typeof prev.sync === "function") prev.sync();
    wx.navigateBack({
      delta: 1,
      fail() {
        wx.redirectTo({ url: "/pages/checkout/checkout" });
      }
    });
  },
  onShow() {
    const cart = (getApp().globalData && getApp().globalData.cart) || [];
    const coupons = annotate(listCoupons(), {
      subtotal: round2(calcTotal(cart)),
      items: cart,
      weekday: new Date().getDay()
    });
    this.setData({
      coupons,
      usableNow: coupons.filter((c) => c.usable).length,
      selectedId: wx.getStorageSync("h404_selected_coupon") || ""
    });
  },
  claim(e) {
    const id = e.currentTarget.dataset.id;
    const claimed = wx.getStorageSync("h404_claimed") || {};
    claimed[id] = true;
    wx.setStorageSync("h404_claimed", claimed);
    this.onShow();
    wx.showToast({ title: "已领取 · 班长核销", icon: "none" });
  },
  claimAll() {
    const claimed = wx.getStorageSync("h404_claimed") || {};
    COUPONS.forEach((c) => { claimed[c.id] = true; });
    wx.setStorageSync("h404_claimed", claimed);
    this.onShow();
    wx.showToast({ title: "已全部领取", icon: "none" });
  },
  select(e) {
    const ds = (e.currentTarget && e.currentTarget.dataset) || {};
    const id = ds.cid || ds.id;
    if (!id) return;
    const item = (this.data.coupons || []).find((c) => c.id === id);
    if (this._fromCheckout() && item && !item.usable) {
      wx.showToast({ title: item.reason || "这张现在不能用", icon: "none" });
      return;
    }
    const claimed = wx.getStorageSync("h404_claimed") || {};
    if (!claimed[id]) {
      claimed[id] = true;
      wx.setStorageSync("h404_claimed", claimed);
    }
    wx.setStorageSync("h404_selected_coupon", id);
    if (this._returnToCaller()) {
      if (item && !item.usable) wx.showToast({ title: item.reason, icon: "none" });
      this._applyAndBack();
      return;
    }
    this.onShow();
    wx.showToast({ title: item && item.usable ? "已选为结算券" : (item && item.reason) || "已选为结算券", icon: "none" });
  },
  clearSelect() {
    wx.removeStorageSync("h404_selected_coupon");
    if (this._returnToCaller()) {
      this._applyAndBack();
      return;
    }
    this.onShow();
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); },
  onShareAppMessage() { return shareCard("coupon"); }
});
