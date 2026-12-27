const { foods, variant } = require("./catalog");
const { MAX_QTY, upsert } = require("../../utils/cart");
const { cartPage } = require("../../components/cart-drawer/cart-page");

const review = cartPage("convenience", foods);

module.exports = {
  ...review,
  showCart() {
    getApp().selectCart("convenience");
    this._opening = false;
    return this.refreshCart();
  },
  onReady() { this.syncDrawer(this.data.cart); },
  toggleDrawer() {
    if (this.data.drawer) return this.closeDrawer();
    if (this.data.count) return review.checkout.call(this);
  },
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
  checkout() {
    if (this.data.drawer) return this.confirmCart();
    if (!this.data.count) return wx.showToast({ title: "请先添加商品", icon: "none" });
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  }
};
