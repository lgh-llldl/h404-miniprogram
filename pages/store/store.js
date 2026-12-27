const { tabs, foods, variant } = require("./catalog");
const { placeLine } = require("../../utils/place");
const { changeQty, upsert } = require("../../utils/cart");
const storeActions = require("./store-actions");

Page({
  ...storeActions,
  noop() {},
  data: {
    tabs, active: 0, rows: foods, query: "", anchor: "",
    counts: {}, cart: [], count: 0, drawer: false, food: null
  },
  onShow() {
    this.setData({ address: placeLine(getApp().globalData.address) || "请选择宿舍床位" });
    return this.showCart();
  },
  addressEdit() {
    wx.navigateTo({ url: "/pages/address/address" });
  },
  jump(index, query = "") {
    const jump = this._jump = {};
    const term = query.trim().toLowerCase().replace(/泡面/g, "方便面");
    const rows = foods.filter(f => (!index || f.category === index) &&
      [f.name, f.desc, f.tag, ...f.flavors, tabs[f.category]].join(" ").toLowerCase().includes(term));
    const patch = query === this.data.query && index === this.data.active ? {} : { query, active: index, rows };
    this.setData({ ...patch, anchor: "" }, () => {
      if (jump !== this._jump || !rows.length) return;
      this.setData({ anchor: "productsTop" });
    });
  },
  search(e) { this.jump(0, e.detail.value); },
  tapTab(e) { this.jump(Number(e.currentTarget.dataset.id)); },
  promote() { this.jump(0); },
  adjust(e) {
    const { id, delta } = e.currentTarget.dataset;
    const cart = getApp().globalData.cart.slice();
    const food = foods.find(f => f.id === id);
    if (Number(delta) > 0) {
      if (food.flavors.length) return this.openOptions(e);
      this.save(upsert(cart, variant(food)));
      return;
    }
    const lines = cart.filter(line => line.id === id);
    if (lines.length > 1) {
      return this.toggleDrawer();
    }
    if (lines.length) this.save(changeQty(cart, lines[0].cartKey || lines[0].id, -1));
  }
});
