const { tabs, foods, variant } = require("./catalog");
const { placeLine } = require("../../utils/place");
const { calcCount, calcTotal, qtyOf, changeQty, upsert } = require("../../utils/cart");
const { toCart } = require("../../utils/nav");

function sections(query) {
  const term = query.trim().toLowerCase();
  return tabs.map((title, index) => ({
    title, index,
    rows: foods.filter(f => (!index || f.category === index) &&
      [f.name, f.desc, f.tag, ...f.flavors, tabs[f.category]].join(" ").toLowerCase().includes(term))
  })).filter(section => section.rows.length && (!term || section.index === 0));
}

Page({
  data: {
    tabs, active: 0, sections: sections(""), query: "", anchor: "",
    counts: {}, cart: [], count: 0, drawer: false, food: null
  },
  onShow() {
    getApp().selectCart("convenience");
    this.setData({ address: placeLine(getApp().globalData.address) || "请选择宿舍床位" });
    this.refreshCart();
  },
  onReady() { this.measure(); },
  onResize() { this.measure(); },
  measure() {
    wx.createSelectorQuery().in(this).select(".products").boundingClientRect(rect => {
      if (rect) this.setData({ lastHeight: "min-height:" + rect.height + "px" });
    }).exec();
  },
  addressEdit() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  jump(index, query = "") {
    this.setData({ query, active: index, sections: sections(query), anchor: "" }, () => {
      this.setData({ anchor: "section" + index });
    });
  },
  search(e) { this.jump(0, e.detail.value); },
  tapTab(e) { this.jump(Number(e.currentTarget.dataset.id)); },
  promote() { this.jump(0); },
  scroll(e) {
    if (this.data.query) return;
    const top = e.detail.scrollTop;
    const unit = wx.getWindowInfo().windowWidth / 750;
    // Section title and row heights match .section-title and .product.
    let offset = 0;
    let active = 0;
    this.data.sections.forEach(section => {
      if (top + 4 >= offset * unit) active = section.index;
      offset += (section.index ? 76 : 0) + section.rows.length * 200;
    });
    if (active !== this.data.active) this.setData({ active });
  },
  detail(e) {
    const food = foods.find(f => f.id === e.currentTarget.dataset.id);
    this.setData({ food, size: 0, flavor: 0, choice: variant(food) });
  },
  choose(e) {
    const { group, index } = e.currentTarget.dataset;
    const options = { size: this.data.size, flavor: this.data.flavor, [group]: Number(index) };
    this.setData({ ...options, choice: variant(this.data.food, options.size, options.flavor) });
  },
  dismiss() { this.setData({ food: null }); },
  confirm() {
    this.save(upsert(getApp().globalData.cart.slice(), this.data.choice));
    this.dismiss();
  },
  refreshCart() {
    const cart = getApp().globalData.cart.map(line => ({
      ...line, cartKey: line.cartKey || line.id, packsText: (line.packs || []).join(" · ")
    }));
    const counts = {};
    foods.forEach(food => { counts[food.id] = qtyOf(cart, food.id); });
    const total = calcTotal(cart).toFixed(2);
    this.setData({
      cart, counts, count: calcCount(cart), total,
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
    const food = foods.find(f => f.id === id);
    if (Number(delta) > 0) {
      if (food.group) return this.detail(e);
      this.save(upsert(cart, variant(food)));
      return;
    }
    const lines = cart.filter(line => line.id === id);
    if (lines.length > 1) return this.setData({ drawer: true });
    if (lines.length) this.save(changeQty(cart, lines[0].cartKey, -1));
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
