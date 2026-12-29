const auth = require("../../utils/auth");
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
    list: [],
    filter: "all",
    unreadMessages: 0,
    tasteLine: taste.line,
    hoursText: statusText(),
    emptyTitle: "还没有订单",
    emptySub: "点一单，当面交到床位",
    counts: { all: 0, active: 0, done: 0, membership: 0 },
    loading: true, cancelling: "", loadError: "", vipError: ""
  },
  onLoad() {
    this._owner = auth.getSession()?.userId;
    this._stopSession = auth.onSessionChange(id => {
      // Initial login and token renewal for the same user keep their own in-flight reads.
      if (!id || (this._owner && this._owner !== id)) {
        this._seq = (this._seq || 0) + 1;
        this._epoch = (this._epoch || 0) + 1;
        this.showOrders([], [], {loading:false, cancelling:"", unreadMessages:0,
          loadError:"登录已变化", vipError:"登录已变化"});
      }
      this._owner = id;
    });
    const capsule = wx.getMenuButtonBoundingClientRect();
    this.setData({ titleTop: capsule.top, titleHeight: capsule.height });
  },
  async onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const seq = this._seq = (this._seq || 0) + 1;
    this._opening = false;
    this.setData({ loading: true });
    this.loadUnreadMessages(seq);
    // Merge once so the selected membership tab never flashes an empty list.
    const [goods, passes] = await Promise.all([
      this.loadGoods().catch(() => null),
      this.loadPasses(seq).catch(() => null)
    ]);
    if (this._seq !== seq) return;
    this.showOrders(goods || [], passes || [], {
      loading: false, loadError: goods ? "" : "商品订单未同步",
      vipError: passes ? "" : "会员订单未同步"
    });
  },
  onUnload() { this._stopSession?.(); this._seq = -1; this._orders = []; },
  retry() { if (!this.data.loading) return this.onShow(); },
  async onPullDownRefresh() {
    try { await this.onShow(); } finally { wx.stopPullDownRefresh(); }
  },
  async loadGoods() {
    return (await orderApi.fetchMyOrders()).map((o) => ({
      ...o,
      art: [...new Set((o.items || []).slice(0, 3).map(orderArt).filter(Boolean))],
      summary: (o.items || []).map((i) => isStoreLine(i) ? [i.name, ...(i.packs || [])].join(" ") : i.name).slice(0, 3).join(" · "),
      coupon: o.coupon || "",
      timeText: fmtTime(o.createdAt),
      bedText: placeLine(o.address),
      phrase: statusPhrase(o.status, o.statusText),
      tagClass: statusTag(o.status)
    }));
  },
  async loadPasses(seq) {
    const passes = [];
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
    return passes;
  },
  showOrders(goods, passes, status) {
    const orders = goods.concat(passes).sort((a, b) => b.createdAt - a.createdAt);
    const counts = {
      all: orders.length, membership: passes.length,
      active: goods.filter(o => o.status !== "delivered" && o.status !== "cancelled").length,
      done: goods.filter(o => o.status === "delivered").length
    };
    this._orders = orders;
    this.applyFilter(this.data.filter, orders, { ...status, counts, hoursText: statusText() });
  },
  navigate(url) {
    if (this._opening) return;
    this._opening = true;
    wx.navigateTo({ url, fail: () => {
      this._opening = false;
      wx.showToast({ title: "打开失败，请重试", icon: "none" });
    } });
  },
  openVip(e) { this.navigate("/pages/vip/vip?channel=" + (e.currentTarget.dataset.channel || "hot_food")); },
  cancelPass(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.loading || this.data.cancelling || !(this._orders || []).some(o =>
      o.type === "membership" && o.id === id && o.paymentStatus === "unpaid")) return;
    const epoch = this._epoch;
    const current = () => this._seq !== -1 && epoch === this._epoch;
    this.setData({ cancelling: id });
    const release = () => { if (current()) this.setData({ cancelling: "" }); };
    wx.showModal({
      title: "取消待付款", content: "合并支付的商品和月卡会一起取消。",
      fail: release,
      success: async res => {
        if (!res.confirm || !current()) return release();
        try {
          await vip.request("/membership/purchases/" + id + "/cancel", {});
        } catch (err) {
          if (!current()) return;
          wx.showToast({ title: "请核对最新订单状态", icon: "none" });
        } finally {
          if (current()) await this.onShow();
          release();
        }
      }
    });
  },
  setFilter(e) {
    const f = e.currentTarget.dataset.f;
    if (f !== this.data.filter) this.applyFilter(f);
  },
  applyFilter(f, orders = (this._orders || []), patch = {}) {
    let list = orders;
    if (f === "membership") list = orders.filter(o => o.type === "membership");
    if (f === "active") list = orders.filter(o => o.type !== "membership" && o.status !== "delivered" && o.status !== "cancelled");
    if (f === "done") list = orders.filter((o) => o.status === "delivered");
    const empty = emptyListCopy(f, orders.length);
    const { loadError, vipError } = Object.assign({}, this.data, patch);
    const filterError = f === "membership" ? vipError : f !== "all" ? loadError :
      loadError && vipError ? "订单未同步" : loadError || vipError;
    this.setData({ ...patch, filter: f, filterError, list, emptyTitle: empty.title, emptySub: empty.sub });
  },
  goMessages() {
    this.navigate("/pages/messages/messages");
  },
  async loadUnreadMessages(seq) {
    try {
      const res = await messageApi.fetchMessages();
      if (seq === this._seq) this.setData({ unreadMessages: res.unreadCount || 0 });
    } catch (e) {}
  },
  open(e) {
    this.navigate("/pages/order-detail/order-detail?id=" + encodeURIComponent(e.currentTarget.dataset.id));
  },
  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const order = (this._orders || []).find((o) => o.id === id);
    startReorder(order);
  },
  goMenu() { this.navigate("/pages/menu/menu"); }
});
