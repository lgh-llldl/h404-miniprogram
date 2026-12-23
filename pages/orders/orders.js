const { isStoreLine } = require("../../utils/cart");
const { findFood, foodImage } = require("../../data/menu");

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
    tasteLine: taste.line,
    hoursText: statusText(),
    emptyTitle: "还没有订单",
    emptySub: "点一单，当面交到床位",
    counts: { all: 0, active: 0, done: 0 }
  },
  onLoad() {
    const capsule = wx.getMenuButtonBoundingClientRect();
    this.setData({ titleTop: capsule.top, titleHeight: capsule.height });
  },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 3 });
    }
    const orders = (wx.getStorageSync("h404_orders") || []).map((o) => ({
      ...o,
      art: [...new Set((o.items || []).slice(0, 3).map(orderArt).filter(Boolean))],
      summary: (o.items || []).map((i) => isStoreLine(i) ? [i.name, ...(i.packs || [])].join(" ") : i.name).slice(0, 3).join(" · "),
      coupon: o.coupon || "",
      timeText: fmtTime(o.createdAt),
      bedText: placeLine(o.address),
      phrase: statusPhrase(o.status, o.statusText),
      tagClass: statusTag(o.status)
    }));
    const counts = {
      all: orders.length,
      active: orders.filter((o) => o.status !== "delivered").length,
      done: orders.filter((o) => o.status === "delivered").length
    };
    this.setData({ orders, counts, hoursText: statusText() });
    this.applyFilter(this.data.filter);
  },
  setFilter(e) {
    const f = e.currentTarget.dataset.f;
    this.setData({ filter: f });
    this.applyFilter(f);
  },
  applyFilter(f) {
    const orders = this.data.orders;
    let list = orders;
    if (f === "active") list = orders.filter((o) => o.status !== "delivered");
    if (f === "done") list = orders.filter((o) => o.status === "delivered");
    const empty = emptyListCopy(f, orders.length);
    this.setData({ list, emptyTitle: empty.title, emptySub: empty.sub });
  },
  open(e) {
    wx.navigateTo({ url: "/pages/order-detail/order-detail?id=" + e.currentTarget.dataset.id });
  },
  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const order = (wx.getStorageSync("h404_orders") || []).find((o) => o.id === id);
    startReorder(order);
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); }
});
