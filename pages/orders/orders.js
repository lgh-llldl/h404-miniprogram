const vip = require("../../utils/vip");
const { plans, yuan } = require("../../data/vip-config");
const { isStoreLine } = require("../../utils/cart");
const { findFood, foodImage } = require("../../data/menu");
const orderApi = require("../../utils/orderApi");
const messageApi = require("../../utils/messageApi");

function orderArt({ id }) {
  if (id === "confess") return "/pages/orders/envelope-love.png";
  if (id === "drink-tea") return "/pages/orders/iced-tea.png";
  if (id === "sauce-extra") return "/assets/nav-sauce.png";
  return id && findFood(id) ? foodImage(id) : "";
}

const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { fmtTime } = require("../../utils/format");
const { statusPhrase, statusTag, emptyListCopy } = require("../../utils/orderStatus");
const { placeLine } = require("../../utils/place");
const { startReorder } = require("../../utils/reorder");

Page({
  data: {
    orders: [],
    list: [],
    filter: "all",
    unreadMessages: 0,
    tasteLine: taste.line,
    hoursText: statusText(),
    emptyTitle: "还没有订单",
    emptySub: "点一单，当面交到床位",
    counts: { all: 0, active: 0, done: 0, membership: 0 },
    loadError: ""
  },
  onLoad() {
    const capsule = wx.getMenuButtonBoundingClientRect();
    this.setData({ titleTop: capsule.top, titleHeight: capsule.height });
  },
  async onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const seq = this._seq = (this._seq || 0) + 1;
    this.loadUnreadMessages();
    let goods = [];
    let loadError = "";
    try {
      goods = (await orderApi.fetchMyOrders()).map((o) => ({
        ...o,
        art: [...new Set((o.items || []).slice(0, 3).map(orderArt).filter(Boolean))],
        summary: (o.items || []).map((i) => isStoreLine(i) ? [i.name, ...(i.packs || [])].join(" ") : i.name).slice(0, 3).join(" · "),
        coupon: o.coupon || "",
        timeText: fmtTime(o.createdAt),
        bedText: placeLine(o.address),
        phrase: statusPhrase(o.status, o.statusText),
        tagClass: statusTag(o.status)
      }));
    } catch (e) {
      loadError = e.message || "订单加载失败";
      goods = [];
    }
    if (this._seq !== seq) return;
    this.showOrders(goods, []);
    if (loadError) this.setData({ loadError });
    const passes = [];
    try {
      let total;
      do {
        const res = await vip.request("/membership/purchases?pageSize=50&offset=" + passes.length);
        if (this._seq !== seq) return;
        total = res.total;
        if (!res.items.length) break;
        for (const p of res.items) {
          const labels = { unpaid: "待支付", closed: "已关闭", refund_pending: "售后中", refunded: "已退款" };
          passes.push({
            type: "membership", id: p.purchaseId, channel: p.channel, paymentStatus: p.paymentStatus,
            orderId: p.orderId || "", name: plans[p.channel].name, total: yuan(p.priceFen),
            createdAt: Date.parse(p.createdAt), timeText: vip.chinaTime(p.createdAt),
            phrase: labels[p.paymentStatus] || (p.membershipStatus === "active" ? "已开通" : "已到期")
          });
        }
      } while (passes.length < total);
      if (this._seq !== seq) return;
      this.showOrders(goods, passes);
      this.setData({ loadError: "" });
    } catch (e) {
      this.setData({ vipError: e.message, loadError: loadError || "" });
    }
  },
  showOrders(goods, passes) {
    const orders = goods.concat(passes).sort((a, b) => b.createdAt - a.createdAt);
    const counts = {
      all: orders.length, membership: passes.length,
      active: goods.filter(o => o.status !== "delivered" && o.status !== "cancelled").length,
      done: goods.filter(o => o.status === "delivered").length
    };
    this.setData({ orders, counts, hoursText: statusText(), vipError: "" });
    this.applyFilter(this.data.filter);
  },
  openVip(e) { wx.navigateTo({ url: "/pages/vip/vip?channel=" + (e.currentTarget.dataset.channel || "hot_food") }); },
  cancelPass(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: "取消待付款", content: "合并支付的商品和月卡会一起取消。", success: async res => {
        if (!res.confirm) return;
        try {
          await vip.request("/membership/purchases/" + id + "/cancel", {});
          this.onShow();
        } catch (err) { wx.showToast({ title: err.message, icon: "none" }); }
      }
    });
  },
  setFilter(e) {
    const f = e.currentTarget.dataset.f;
    this.setData({ filter: f });
    this.applyFilter(f);
  },
  applyFilter(f) {
    const orders = this.data.orders;
    let list = orders;
    if (f === "membership") list = orders.filter(o => o.type === "membership");
    if (f === "active") list = orders.filter(o => o.type !== "membership" && o.status !== "delivered" && o.status !== "cancelled");
    if (f === "done") list = orders.filter((o) => o.status === "delivered");
    const empty = emptyListCopy(f, orders.length);
    this.setData({ list, emptyTitle: empty.title, emptySub: empty.sub });
  },
  goMessages() {
    wx.navigateTo({ url: "/pages/messages/messages" });
  },
  async loadUnreadMessages() {
    try {
      const res = await messageApi.fetchMessages();
      this.setData({ unreadMessages: res.unreadCount || 0 });
    } catch (e) {}
  },
  open(e) {
    wx.navigateTo({ url: "/pages/order-detail/order-detail?id=" + e.currentTarget.dataset.id });
  },
  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const order = (this.data.orders || []).find((o) => o.id === id);
    startReorder(order);
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); }
});
