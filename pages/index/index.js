const { categories } = require("../../data/menu");
const taste = require("../../utils/taste");
const { statusText, isOpen } = require("../../utils/hours");
const { claimedCount } = require("../../data/coupons");
const { getRecentFoods } = require("../../utils/recent");
const { shareCard } = require("../../utils/share");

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
    this.setData({ nightHint: hour >= 21 || hour < 5, couponCount: claimedCount(), hoursText: statusText(hour), shopOpen: isOpen(hour), annText: isOpen(hour) ? (taste.hook + " · " + taste.line) : statusText(hour) });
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
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); },
  goWed() { wx.navigateTo({ url: "/pages/menu/menu?cat=wed" }); },
  goFood(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/goods/goods?id=" + id });
  },
  goConfess() { wx.navigateTo({ url: "/pages/goods/goods?id=confess" }); },
  goNight() { wx.navigateTo({ url: "/pages/goods/goods?id=night-fix" }); },
  goCrisp() { wx.navigateTo({ url: "/pages/menu/menu?cat=hot" }); },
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
