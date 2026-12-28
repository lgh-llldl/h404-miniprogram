const infoLink = require("../../utils/infoLink");
const { claimedCount } = require("../../data/coupons");
const taste = require("../../utils/taste");
const { profileCopy } = require("../../utils/profile");
const { seedDemoAddressIfEmpty, seedDemoCoupon } = require("../../utils/demo");
const messageApi = require("../../utils/messageApi");

Page({
  data: {
    orderCount: 0,
    unreadMessages: 0,
    couponCount: 0,
    taskCount: 0,
    emptyShow: true,
    emptyTitle: "还没开始用",
    emptySub: "先绑床位，再去卡包领券，然后点一单",
    bedText: "还没绑定床位",
    bedHint: "先填楼栋、寝室和床位",
    couponHint: "还没领券，去卡包看看",
    ticketHint: "还没有少餐退补",
    orderHint: "还没有订单",
    tasteLine: taste.line
  },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 4 });
    }
    const orders = wx.getStorageSync("h404_orders") || [];
    const tasks = wx.getStorageSync("h404_tasks") || {};
    let claimed = {};
    try { claimed = wx.getStorageSync("h404_claimed") || {}; } catch (e) { claimed = {}; }
    const a = getApp().globalData.address;
    const tickets = wx.getStorageSync("h404_tickets") || [];
    const copy = profileCopy({
      orderCount: orders.length,
      couponCount: claimedCount(claimed),
      ticketCount: tickets.length,
      address: a
    });
    this.setData({
      orderCount: orders.length,
      couponCount: claimedCount(claimed),
      taskCount: Object.keys(tasks).filter((k) => tasks[k]).length,
      bedText: copy.bedText,
      bedHint: copy.bedHint,
      couponHint: copy.couponHint,
      ticketHint: copy.ticketHint,
      orderHint: copy.orderHint,
      emptyShow: copy.empty.show,
      emptyTitle: copy.empty.title,
      emptySub: copy.empty.sub
    });
    this.loadUnreadMessages();
  },
  goPlay() { infoLink(this, "/pages/play/play", { tab: true }); },
  goVip() { infoLink(this, "/pages/vip/vip"); },
  goMember() { infoLink(this, "/pages/member/member"); },
  goAddress() { infoLink(this, "/pages/address/address"); },
  goCoupons() { infoLink(this, "/pages/coupons/coupons"); },
  goOrders() { infoLink(this, "/pages/orders/orders", { tab: true }); },
  goMessages() { infoLink(this, "/pages/messages/messages"); },
  async loadUnreadMessages() {
    try {
      const res = await messageApi.fetchMessages();
      this.setData({ unreadMessages: res.unreadCount || 0 });
    } catch (e) {}
  },
  clearRecent() {
    try { wx.removeStorageSync("h404_recent_foods"); } catch (e) {}
    wx.showToast({ title: "已清除最近加购", icon: "none" });
  },
  seedDemo() {
    seedDemoAddressIfEmpty();
    seedDemoCoupon();
    wx.showToast({ title: "已写入演示床位/券", icon: "none" });
    this.onShow();
  },
  goPackaging(){ infoLink(this, "/pages/packaging/packaging"); },
  goSupport() {
    if (this._followingLink) return;
    const state = getApp().globalData;
    state.openSupport = true;
    infoLink(this, "/pages/inbox/index", { tab: true, onFail() { state.openSupport = false; } });
  },
  goHelp(){ infoLink(this, "/pages/help/help"); },
  goPrivacy(){ infoLink(this, "/pages/privacy/privacy"); },
  goVipAgreement(){ infoLink(this, "/pages/vip-agreement/vip-agreement"); },
  goCompliance(){ infoLink(this, "/pages/compliance/compliance"); },
  goCaptain() { infoLink(this, "/pages/captain/captain"); },
  goTickets() {
    const tickets = wx.getStorageSync("h404_tickets") || [];
    if (!tickets.length) {
      wx.showModal({ title: "少餐退补", content: this.data.ticketHint, showCancel: false });
      return;
    }
    const text = tickets.slice(0, 5).map((t) => t.orderId + ": " + t.text).join("\n");
    wx.showModal({ title: "少餐退补", content: text, showCancel: false });
  }
});
