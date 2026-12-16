const taste = require("../../utils/taste");
const { statusText, isOpen } = require("../../utils/hours");
const { claimedCount } = require("../../data/coupons");
const { getRecentFoods } = require("../../utils/recent");
const { shareCard } = require("../../utils/share");
const { toMenu, toGoods } = require("../../utils/nav");
const { normalizeRoom } = require("../../utils/place");
const { startReorder } = require("../../utils/reorder");
const bg = require("../../data/homeBackground");

function readChrome() {
  let statusBar = 20;
  let navBar = 44;
  let capsulePad = 96;
  let windowWidth = 375;
  try {
    const sys = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync();
    windowWidth = sys.windowWidth || 375;
    statusBar = sys.statusBarHeight || 20;
    const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    if (menu && menu.width && menu.left > 0) {
      const next = (menu.top - statusBar) * 2 + menu.height;
      if (next >= 32 && next <= 96) navBar = next;
      capsulePad = Math.max(12, windowWidth - menu.left + 8);
    }
  } catch (e) {}
  return { statusBar: statusBar, navBar: navBar, capsulePad: capsulePad, windowWidth: windowWidth };
}

Page({
  data: {
    bg,
    statusBar: 20,
    navBar: 44,
    capsulePad: 96,
    windowWidth: 375,
    dormText: "未绑定宿舍床位 · 点此设置",
    lastOrder: null,
    recentFood: null,
    tasteLine: taste.line,
    nightHint: false,
    couponCount: 0,
    hoursText: statusText(),
    shopOpen: true,
    annText: taste.hook + " · " + taste.priceHook,
    bound: false,
    boundMark: "H",
    memberTitle: "绑定床位，热食交到手",
    memberSub: "先写楼栋、寝室和床",
    bedShort: "—",
    couponText: "—",
    orderShort: "—"
  },
  onLoad() {
    this.setData(readChrome());
  },
  onResize() {
    this.setData(readChrome());
  },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    const a = getApp().globalData.address;
    const hour = new Date().getHours();
    const open = isOpen(hour);
    const coupons = claimedCount();
    const orders = wx.getStorageSync("h404_orders") || [];
    const recent = getRecentFoods();
    const room = a ? normalizeRoom(a.room) : "";
    const bound = !!(a && a.dorm && room && a.bed);
    const last = orders[0] || null;
    this.setData({
      dormText: bound ? a.dorm + " · " + room + "室 · " + a.bed : "未绑定宿舍床位 · 点此设置",
      nightHint: hour >= 21 || hour < 5,
      couponCount: coupons,
      hoursText: statusText(hour),
      shopOpen: open,
      annText: open ? taste.hook + " · " + taste.priceHook : "",
      lastOrder: last,
      recentFood: recent[0] || null,
      bound: bound,
      boundMark: bound ? "床" : "H",
      memberTitle: bound ? "床位已绑定，热食交到手" : "请绑定，享受更多床位福利",
      memberSub: bound ? a.dorm + " · 当面交" : "先写楼栋、寝室和床",
      bedShort: bound ? a.bed : "—",
      couponText: coupons ? coupons + " 张" : "—",
      orderShort: last ? "再来" : "—"
    });
  },
  goMenu() { toMenu(); },
  goWed() { toMenu("wed"); },
  goCombo() { toMenu("combo"); },
  goFood(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) { toMenu(); return; }
    toGoods(id);
  },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  goMember() { wx.switchTab({ url: "/pages/member/member" }); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address" }); },
  goPackaging() { wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  goPlay() { wx.switchTab({ url: "/pages/play/play" }); },
  goProfile() { wx.switchTab({ url: "/pages/profile/profile" }); },
  onShareAppMessage() {
    return shareCard("home");
  },
  reorderLast() {
    startReorder(this.data.lastOrder);
  },
  reorderOrOrders() {
    if (this.data.lastOrder) this.reorderLast();
    else this.goOrders();
  }
});
