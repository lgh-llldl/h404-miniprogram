const { takeoutMenu, packagingOptions } = require("../../data/menu");
const { calcCount, calcTotal, qtyOf, changeQty, upsert } = require("../../utils/cart");
const { toCart } = require("../../utils/nav");

const packs = packagingOptions.filter(p => p.default).map(p => p.label);

Page({
  data: {
    tabs: takeoutMenu.map(({ id, name }) => ({ id, name })),
    active: "hot",
    foods: takeoutMenu[0].foods,
    counts: {}, cart: [], count: 0, drawer: false, highlight: false, anchor: ""
  },
  onLoad(query) {
    this.select(query && query.cat);
  },
  onShow() {
    this.refreshCart();
  },
  onUnload() {
    clearTimeout(this.flashTimer);
  },
  select(id, highlight = false) {
    const category = takeoutMenu.find(c => c.id === id) || takeoutMenu[0];
    clearTimeout(this.flashTimer);
    this.setData({ active: category.id, foods: category.foods, anchor: "", highlight: false }, () => {
      this.setData({ anchor: "listTop", highlight });
      if (highlight) this.flashTimer = setTimeout(() => this.setData({ highlight: false }), 1100);
    });
  },
  tapTab(e) {
    this.select(e.currentTarget.dataset.id);
  },
  promote() {
    this.select("hot", true);
  },
  detail(e) {
    wx.navigateTo({ url: "/pages/goods/goods?id=" + e.currentTarget.dataset.id });
  },
  refreshCart() {
    const cart = getApp().globalData.cart.map(line => ({
      ...line, cartKey: line.cartKey || line.id, packsText: (line.packs || []).join(" · ")
    }));
    const counts = {};
    takeoutMenu[0].foods.forEach(food => { counts[food.id] = qtyOf(cart, food.id); });
    const total = calcTotal(cart).toFixed(2);
    this.setData({
      cart, counts, count: calcCount(cart), total: total.replace(/0$/, ""),
      drawer: cart.length > 0 && this.data.drawer
    });
  },
  save(cart) {
    getApp().saveCart(cart);
    this.refreshCart();
  },
  adjust(e) {
    const { id, delta } = e.currentTarget.dataset;
    const cart = getApp().globalData.cart.slice();
    const food = this.data.foods.find(item => item.id === id);
    const cartKey = id + "::" + packs.join("|");
    if (Number(delta) > 0) {
      this.save(upsert(cart, { ...food, packs, cartKey }));
    } else {
      const line = cart.find(x => x.cartKey === cartKey) || cart.find(x => x.id === id);
      if (line) this.save(changeQty(cart, line.cartKey || id, -1));
    }
  },
  drawerChange(e) {
    this.save(changeQty(getApp().globalData.cart.slice(), e.detail.key, e.detail.delta));
  },
  clearCart() {
    this.save([]);
  },
  toggleDrawer() {
    this.setData({ drawer: !!this.data.count && !this.data.drawer });
  },
  goCart() {
    this.setData({ drawer: false });
    toCart();
  },
  checkout() {
    if (!this.data.count) return wx.showToast({ title: "请先添加商品", icon: "none" });
    this.setData({ drawer: false });
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  }
});
