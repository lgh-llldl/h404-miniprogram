const { takeoutMenu, hotFoods: foods, packagingOptions } = require("../../data/menu");
const { calcCount, calcTotal, qtyOf, changeQty, upsert } = require("../../utils/cart");
const { toCart } = require("../../utils/nav");

const { placeLine } = require("../../utils/place");
const packs = packagingOptions.filter(p => p.default).map(p => p.label);

Page({
  data: {
    tabs: takeoutMenu.map(({ id, name }) => ({ id, name })),
    active: "hot",
    sections: takeoutMenu, query: "",
    counts: {}, cart: [], count: 0, drawer: false, highlight: false, anchor: ""
  },
  onLoad(query) {
    this.select(query && query.cat);
  },
  onShow() {
    getApp().selectCart("hot_food");
    this.setData({ address: placeLine(getApp().globalData.address) || "请选择宿舍床位" });
    this.refreshCart();
  },
  addressEdit() { wx.navigateTo({ url: "/pages/address/address" }); },
  onReady() { this.measure(); },
  onResize() { this.measure(); },
  measure() {
    const q = wx.createSelectorQuery().in(this);
    q.select(".products").boundingClientRect();
    q.selectAll(".section").boundingClientRect();
    q.exec(([box, rows]) => {
      if (!box || rows.length !== takeoutMenu.length || this.data.query) return;
      this.offsets = rows.map(row => row.top - rows[0].top);
      this.setData({ lastHeight: "min-height:" + box.height + "px" });
    });
  },
  scroll(e) {
    if (!this.offsets || this.data.query) return;
    let active = "hot";
    this.offsets.forEach((top, i) => {
      if (e.detail.scrollTop + 3 >= top) active = takeoutMenu[i].id;
    });
    if (active !== this.data.active) this.setData({ active });
  },
  search(e) {
    const query = e.detail.value;
    const term = query.trim().toLowerCase();
    if (!term) return this.select("hot");
    const matches = foods.filter(f => [f.name, f.desc, f.tag].join(" ").toLowerCase().includes(term));
    this.setData({ query, active: matches.length && matches[0].single ? "iced" : "hot",
      sections: [{ id: "results", foods: matches }], anchor: "sec-results", highlight: false });
  },
  onUnload() {
    clearTimeout(this.flashTimer);
  },
  select(id, highlight = false) {
    const category = takeoutMenu.find(c => c.id === id) || takeoutMenu[0];
    clearTimeout(this.flashTimer);
    const restore = !!this.data.query;
    const patch = restore ? { sections: takeoutMenu, query: "" } : {};
    this.setData({ ...patch, active: category.id, anchor: "", highlight: false }, () => {
      if (restore) this.measure();
      this.setData({ anchor: "sec-" + category.id, highlight });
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
    foods.forEach(food => { counts[food.id] = qtyOf(cart, food.id); });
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
    const food = foods.find(item => item.id === id);
    const options = food.single ? [] : packs;
    const cartKey = id + "::" + options.join("|");
    if (Number(delta) > 0) {
      this.save(upsert(cart, { ...food, packs: options, cartKey }));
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
