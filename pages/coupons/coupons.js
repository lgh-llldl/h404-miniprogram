const infoLink = require("../../utils/infoLink");
const taste = require("../../utils/taste");
const { listCoupons, COUPONS, walletState } = require("../../data/coupons");

Page({
  data: { coupons: [], from: "", selectedId: "", walletTitle: "", walletSub: "", walletKind: "", walletLeft: 0, tasteLine: taste.line },
  onLoad(q) {
    this._from = (q && q.from) || "";
    this.setData({ from: this._from });
  },
  _fromCheckout() {
    const opt = (this.options && this.options.from) || "";
    return this._from === "checkout" || opt === "checkout" || this.data.from === "checkout";
  },
  _applyAndBack() {
    this._returning = true;
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const prev = pages[pages.length - 2];
    if (prev && typeof prev.syncCoupon === "function") prev.syncCoupon();
    wx.navigateBack({
      delta: 1,
      fail: () => {
        wx.redirectTo({ url: "/pages/checkout/checkout", fail: () => {
          this._returning = false;
          wx.showToast({ title: "返回失败，请重试", icon: "none" });
        } });
      }
    });
  },
  onShow() {
    const coupons = listCoupons();
    const wallet = walletState(coupons);
    this.setData({
      coupons,
      walletTitle: wallet.title,
      walletSub: wallet.sub,
      walletKind: wallet.kind,
      walletLeft: wallet.left || 0,
      selectedId: wx.getStorageSync("h404_selected_coupon") || ""
    });
  },
  claim(e) {
    if (this._returning || this._followingLink) return;
    const id = e.currentTarget.dataset.id;
    const claimed = wx.getStorageSync("h404_claimed") || {};
    claimed[id] = true;
    wx.setStorageSync("h404_claimed", claimed);
    this.onShow();
    wx.showToast({ title: "已领取 · 班长核销", icon: "none" });
  },
  claimAll() {
    if (this._returning || this._followingLink) return;
    const claimed = wx.getStorageSync("h404_claimed") || {};
    COUPONS.forEach((c) => { claimed[c.id] = true; });
    wx.setStorageSync("h404_claimed", claimed);
    this.onShow();
    wx.showToast({ title: "已全部领取", icon: "none" });
  },
  select(e) {
    if (this._returning || this._followingLink) return;
    const ds = (e.currentTarget && e.currentTarget.dataset) || {};
    const id = ds.cid || ds.id;
    if (!id) return;
    const claimed = wx.getStorageSync("h404_claimed") || {};
    if (!claimed[id]) {
      claimed[id] = true;
      wx.setStorageSync("h404_claimed", claimed);
    }
    wx.setStorageSync("h404_selected_coupon", id);
    if (this._fromCheckout()) {
      this._applyAndBack();
      return;
    }
    this.onShow();
    wx.showToast({ title: "已选为结算券", icon: "none" });
  },
  clearSelect() {
    if (this._returning || this._followingLink) return;
    wx.removeStorageSync("h404_selected_coupon");
    if (this._fromCheckout()) {
      this._applyAndBack();
      return;
    }
    this.onShow();
  },
  goMenu() { if (!this._returning) infoLink(this, "/pages/menu/menu"); }
});
