const { categories } = require("../../data/menu");
const taste = require("../../utils/taste");
const { statusText, isOpen } = require("../../utils/hours");
const { claimedCount } = require("../../data/coupons");
const { getRecentFoods } = require("../../utils/recent");
const { randomTip } = require("../../data/tips");
const { shareCard } = require("../../utils/share");
const { toMenu, toGoods } = require("../../utils/nav");

Page({
  data: {
    highlights: [],
    dormText: "未绑定宿舍床位 · 点此设置",
    lastOrder: null,
    recentFoods: [],
    tasteLine: taste.line,
    nightHint: false,
    couponCount: 0,
    hoursText: statusText(),
    shopOpen: true,
    annText: "",
    dormTip: "",
    imgErr: {}
  },
  onImgErr(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.imgErr[id]) return;
    const imgErr = Object.assign({}, this.data.imgErr);
    imgErr[id] = true;
    this.setData({ imgErr });
  },
  onShow() {
    const a = getApp().globalData.address;
    this.setData({
      dormText: a ? `${a.dorm} · ${a.room}室 · ${a.bed}` : "未绑定宿舍床位 · 点此设置"
    });
    const hour = new Date().getHours();
    this.setData({ nightHint: hour >= 21 || hour < 5, couponCount: claimedCount(), hoursText: statusText(hour), shopOpen: isOpen(hour), annText: isOpen(hour) ? (taste.hook + " · " + taste.line) : statusText(hour), dormTip: randomTip() });
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    const isWed = new Date().getDay() === 3;
    const hot = (isWed && categories.find((c) => c.id === "wed")) || categories.find((c) => c.id === "hot") || categories[0];
    const orders = wx.getStorageSync("h404_orders") || [];
    this.setData({
      highlights: (hot && hot.foods) || [],
      lastOrder: orders[0] || null,
      recentFoods: getRecentFoods()
    });
  },
  goMenu() { toMenu(); },
  goWed() { toMenu("wed"); },
  goFood(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) { toMenu(); return; }
    toGoods(id);
  },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  goMember() { wx.switchTab({ url: "/pages/member/member" }); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  goPlay() { wx.switchTab({ url: "/pages/play/play" }); },
  onShareAppMessage() {
    return shareCard("home");
  },
  reorderLast() {
    const o = this.data.lastOrder;
    if (!o) return;
    getApp().saveCart((o.items || []).slice());
    if (o.address) getApp().saveAddress(o.address);
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  }
});
