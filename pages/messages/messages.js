const messageApi = require("../../utils/messageApi");
const { fmtTime } = require("../../utils/format");

Page({
  data: {
    items: [],
    unreadCount: 0,
    loading: false,
    loadError: ""
  },
  onShow() {
    this.load();
  },
  async onPullDownRefresh() {
    try {
      await this.load();
    } finally {
      if (typeof wx !== "undefined" && wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    }
  },
  async load() {
    const seq = (this._seq = (this._seq || 0) + 1);
    this.setData({ loading: true, loadError: "" });
    try {
      const res = await messageApi.fetchMessages();
      if (this._seq !== seq) return;
      const items = (res.items || []).map((m) => Object.assign({}, m, {
        timeText: fmtTime(m.createdAt)
      }));
      await Promise.all(items.map(async item => {
        item.resolvedPhotoUrl = await require("../../utils/privateProof")(item.photoUrl);
      }));
      if (this._seq !== seq) return;
      this.setData({
        items,
        unreadCount: res.unreadCount || 0,
        loading: false,
        loadError: ""
      });
      // Auto-mark unread messages as read when the messages page is opened.
      const unread = items.filter((m) => m.isUnread);
      if (unread.length) {
        let latestUnread = res.unreadCount || 0;
        for (const msg of unread) {
          try {
            const r = await messageApi.markMessageRead(msg.messageId);
            if (r && typeof r.unreadCount === "number") latestUnread = r.unreadCount;
          } catch (e) {}
        }
        if (this._seq === seq) {
          this.setData({
            unreadCount: latestUnread,
            items: this.data.items.map((m) => Object.assign({}, m, { isUnread: false }))
          });
        }
      }
    } catch (e) {
      if (this._seq !== seq) return;
      this.setData({
        loading: false,
        loadError: (e && e.message) || "消息加载失败，请下拉重试"
      });
    }
  },
  openOrder(e) {
    const orderId = e.currentTarget.dataset.orderId;
    if (!orderId) return;
    wx.navigateTo({ url: "/pages/order-detail/order-detail?id=" + encodeURIComponent(orderId) });
  },
  previewPhoto(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.previewImage({ current: url, urls: [url] });
  },
  goOrders() {
    wx.switchTab({ url: "/pages/orders/orders" });
  }
});
