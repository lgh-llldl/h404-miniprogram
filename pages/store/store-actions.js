const { foods, variant } = require("./catalog");
const { MAX_QTY, calcCount, calcTotal, qtyOf, changeQty, upsert } = require("../../utils/cart");
const { toCart } = require("../../utils/nav");

module.exports = {
  detail(e) {
    const id = e.currentTarget.dataset.id;
    const url = "/pages/store/detail?id=" + encodeURIComponent(id);
    if (getCurrentPages().length >= 8) wx.redirectTo({ url });
    else wx.navigateTo({ url });
  },
  openOptions(e) {
    const food = foods.find(f => f.id === e.currentTarget.dataset.id);
    if (!food.flavors.length) return;
    this.setData({ food, num: 1, flavor: 0, choice: variant(food) });
  },
  choose(e) {
    const flavor = Number(e.currentTarget.dataset.index);
    this.setData({ flavor, choice: variant(this.data.food, flavor) });
  },
  changeNum(e) {
    const num = this.data.num + Number(e.currentTarget.dataset.delta);
    this.setData({ num: Math.max(1, Math.min(MAX_QTY, num)) });
  },
  dismiss() { this.setData({ food: null }); },
  confirm() {
    this.save(upsert(getApp().globalData.cart.slice(), { ...this.data.choice, num: this.data.num }));
    this.dismiss();
  },
  refreshCart() {
    const cart = getApp().globalData.cart.map(line => ({
      ...line, image: foods.find(food => food.id === line.id)?.image || "",
      cartKey: line.cartKey || line.id, packsText: (line.packs || []).join(" · ")
    }));
    const counts = {};
    foods.forEach(food => { counts[food.id] = qtyOf(cart, food.id); });
    const total = calcTotal(cart).toFixed(2);
    this.setData({
      cart, counts, count: calcCount(cart), total,
      drawer: cart.length > 0 && this.data.drawer
    }, () => this.syncDrawer());
  },
  syncDrawer() {
    const drawer = this.selectComponent("#store-cart-drawer");
    if (drawer) drawer.setStoreItems(this.data.cart);
  },
  save(cart) {
    getApp().saveCart(cart);
    this.refreshCart();
  },
  drawerChange(e) {
    this.save(changeQty(getApp().globalData.cart.slice(), e.detail.key, e.detail.delta));
  },
  clearCart() {
    this.save([]);
  },
  toggleDrawer() {
    this.setData({ drawer: !!this.data.count && !this.data.drawer }, () => this.syncDrawer());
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
};
