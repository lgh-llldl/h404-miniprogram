const { listCoupons, COUPONS } = require("../../data/coupons");

Page({
  data: { coupons: [], from: "", selectedId: "" },
  onLoad(q) {
    this.setData({ from: (q && q.from) || "" });
  },
  onShow() {
    const coupons = listCoupons();
    this.setData({
      coupons,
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
    const id = e.currentTarget.dataset.id;
    const claimed = wx.getStorageSync("h404_claimed") || {};
    if (!claimed[id]) {
      claimed[id] = true;
      wx.setStorageSync("h404_claimed", claimed);
    }
    wx.setStorageSync("h404_selected_coupon", id);
    this.onShow();
    if (this.data.from === "checkout") {
      wx.showToast({ title: "已选券", icon: "success" });
      setTimeout(() => wx.navigateBack(), 350);
      return;
    }
    wx.showToast({ title: "已选为结算券", icon: "none" });
  },
  clearSelect() {
    wx.removeStorageSync("h404_selected_coupon");
    this.onShow();
    if (this.data.from === "checkout") {
      setTimeout(() => wx.navigateBack(), 200);
    }
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); }
});
