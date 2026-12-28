const infoLink = require("../../utils/infoLink");
const proofBatch = require("../../utils/proofBatch");
const messageApi = require("../../utils/messageApi");
const { fmtTime } = require("../../utils/format");

Page({
  data: {
    items: [],
    unreadCount: 0,
    loading: false,
    loadError: ""
  },
  onUnload() { proofBatch.clear(this); },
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
    const batch = await proofBatch.begin(this);
    const valid = () => proofBatch.current(this,batch);
    if (!valid()) return;
    this.setData({ loading: true, loadError: "" });
    try {
      const res = await messageApi.fetchMessages();
      if (!valid()) return;
      const items = (res.items || []).map((m) => Object.assign({}, m, {
        timeText: fmtTime(m.createdAt)
      }));
      await Promise.all(items.map(async item => {
        item.resolvedPhotoUrl = await require("../../utils/privateProof")(item.photoUrl,batch);
      }));
      if (!valid()) return;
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
        const confirmed = new Map();
        for (const msg of unread) {
          if (!valid()) return;
          try {
            const r = await messageApi.markMessageRead(msg.messageId, batch);
            if (r && r.messageId === msg.messageId && r.readAt) {
              confirmed.set(msg.messageId, r.readAt);
              latestUnread = Number.isInteger(r.unreadCount) && r.unreadCount >= 0
                ? r.unreadCount : Math.max(0, latestUnread - 1);
            }
          } catch (e) {
            if ([401,403].includes(e.statusCode) || e.code === "UNAUTHORIZED") {
              if (valid()) proofBatch.clear(this);
              return;
            }
          }
        }
        if (valid()) {
          this.setData({
            unreadCount: latestUnread,
            items: this.data.items.map(m => confirmed.has(m.messageId)
              ? Object.assign({}, m, { isUnread: false, readAt: confirmed.get(m.messageId) }) : m)
          });
        }
      }
    } catch (e) {
      if (!valid()) return;
      this.setData({
        loading: false,
        loadError: (e && e.message) || "消息加载失败，请下拉重试"
      });
    }
  },
  openOrder(e) {
    const orderId = e.currentTarget.dataset.orderId;
    if (!orderId) return;
    infoLink(this, "/pages/order-detail/order-detail?id=" + encodeURIComponent(orderId), { keepPage: true });
  },
  previewPhoto(e) {
    const url = e.currentTarget.dataset.url;
    if (!proofBatch.current(this,this._proofBatch) || !url) return;
    if (!this.data.items.some(item => item.resolvedPhotoUrl === url)) return;
    wx.previewImage({ current: url, urls: [url] });
  },
  goOrders() {
    infoLink(this, "/pages/orders/orders", { tab: true });
  }
});
