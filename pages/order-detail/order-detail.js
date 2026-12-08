const FLOW = [
  { key: "paid", label: "已支付" },
  { key: "cooking", label: "商家制作" },
  { key: "picked", label: "骑手取餐" },
  { key: "building", label: "进入楼栋" },
  { key: "delivered", label: "已送到床位" }
];

Page({
  reportMissing(){ wx.showToast({ title: "已通知班长·少餐退补", icon: "none" }); },

  copyInvite(){ wx.setClipboardData({ data: 'H404 崩溃星期三 · 宿舍床位专送 · 打开小程序再来一单' }); },
  data: {
    order: null,
    timeline: [],
    addressText: "",
    canAdvance: false
  },
  onLoad(query) {
    this.orderId = query.id;
  },
  onShow() {
    this.load();
  },
  load() {
    const orders = wx.getStorageSync("h404_orders") || [];
    const order = orders.find((o) => o.id === this.orderId);
    if (!order) return;
    const idx = FLOW.findIndex((f) => f.key === order.status);
    const timeline = FLOW.map((f, i) => ({ ...f, on: i <= idx }));
    const a = order.address || {};
    this.setData({
      order,
      timeline,
      addressText: `${a.dorm || ""} ${a.room || ""} ${a.bed || ""}`,
      canAdvance: idx < FLOW.length - 1
    });
  },
  advance() {
    const orders = wx.getStorageSync("h404_orders") || [];
    const i = orders.findIndex((o) => o.id === this.orderId);
    if (i < 0) return;
    const idx = FLOW.findIndex((f) => f.key === orders[i].status);
    if (idx < 0 || idx >= FLOW.length - 1) return;
    orders[i].status = FLOW[idx + 1].key;
    orders[i].statusText = FLOW[idx + 1].label;
    wx.setStorageSync("h404_orders", orders);
    this.load();
  }
});
