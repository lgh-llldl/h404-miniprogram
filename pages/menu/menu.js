const { takeoutMenu, hotFoods: foods, packagingOptions } = require("../../data/menu");
const { changeQty, upsert } = require("../../utils/cart");
const { cartPage } = require("../../components/cart-drawer/cart-page");

const { placeLine } = require("../../utils/place");
const packs = packagingOptions.filter(p => p.default).map(p => p.label);

Page({
  ...cartPage("hot_food", foods),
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
    this._detailOpening = false;
    this._opening = false;
    return this.refreshCart();
  },
  addressEdit() { wx.navigateTo({ url: "/pages/address/address" }); },
  onReady() { this.measure(); this.syncDrawer(this.data.cart); },
  onResize() { this.measure(); },
  measure() {
    const q = wx.createSelectorQuery().in(this);
    q.select(".products").boundingClientRect();
    q.selectAll(".section").boundingClientRect();
    q.exec(([box, rows]) => {
      if (!box || !rows || rows.length !== takeoutMenu.length || this.data.query) return;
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
    if (query === this.data.query) return;
    this._selection = null;
    const term = query.trim().toLowerCase();
    if (!term) return this.select("hot");
    const matches = foods.filter(f => [f.name, f.desc, f.tag].join(" ").toLowerCase().includes(term));
    this.setData({ query, active: matches.length && matches[0].single ? "iced" : "hot",
      sections: [{ id: "results", foods: matches }], anchor: "sec-results", highlight: false });
  },
  clearSearch() { this.select("hot"); },
  onUnload() {
    this._selection = null;
    clearTimeout(this.flashTimer);
  },
  select(id, highlight = false) {
    const category = takeoutMenu.find(c => c.id === id) || takeoutMenu[0];
    clearTimeout(this.flashTimer);
    const selection = this._selection = {};
    const restore = !!this.data.query;
    const patch = restore ? { sections: takeoutMenu, query: "" } : {};
    this.setData({ ...patch, active: category.id, anchor: "", highlight: false }, () => {
      if (this._selection !== selection) return;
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
    if (this._detailOpening || this.data.drawer) return;
    this._detailOpening = true;
    wx.navigateTo({ url: "/pages/goods/goods?id=" + encodeURIComponent(e.currentTarget.dataset.id),
      fail: () => {
        this._detailOpening = false;
        wx.showToast({ title: "打开失败，请重试", icon: "none" });
      }
    });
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
  }
});
