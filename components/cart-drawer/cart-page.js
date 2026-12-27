const { calcCount, calcTotal, changeQty, qtyOf } = require("../../utils/cart");
const { displayCart, sameCart, refreshQuote } = require("../../utils/cartReview");
const { plans } = require("../../data/vip-config");
const { getSelected } = require("../../data/coupons");

function cartPage(channel, foods) {
  const plan = plans[channel];
  return {
    async refreshQuote() {
      const result = await refreshQuote.call(this);
      this.syncDrawer(this.data.cart);
      setTimeout(() => this.syncDrawer(this.data.cart), 50);
      return result;
    },
    refreshCart() {
      const cart = displayCart(getApp().globalData.cart);
      const counts = {};
      foods.forEach(food => { counts[food.id] = qtyOf(cart, food.id); });
      const drawer = cart.length > 0 && this.data.drawer;
      this.setData({
        plan, cart, counts, count: calcCount(cart), drawer,
        total: calcTotal(cart).toFixed(2)
      }, () => this.syncDrawer(cart));
      if (drawer) return this.refreshQuote();
      this.closeDrawer();
    },
    // Ensure the mounted drawer receives the exact lines after page data hydration.
    syncDrawer(cart) {
      if (typeof this.selectComponent !== "function") return;
      const drawer = this.selectComponent("#review");
      if (drawer && typeof drawer.setLines === "function") drawer.setLines(cart || []);
    },
    save(cart) {
      getApp().saveCart(cart);
      return this.refreshCart();
    },
    drawerChange(e) {
      return this.save(changeQty(getApp().globalData.cart.slice(), e.detail.key, e.detail.delta));
    },
    clearCart() {
      this.save([]);
    },
    checkout() {
      if (!this.data.count) return wx.showToast({ title: "请先添加商品", icon: "none" });
      if (this.data.drawer) return;
      this.setData({ drawer: true, buyPass: false }, () => this.syncDrawer(this.data.cart));
      return this.refreshQuote();
    },
    closeDrawer() {
      this._request = null;
      this.setData({ drawer: false, buyPass: false, quote: null, bill: {}, error: "", loading: false });
    },
    togglePass() {
      if (!this.data.quote || this.data.quote.memberActive) return;
      this.setData({ buyPass: !this.data.buyPass });
      return this.refreshQuote();
    },
    confirmCart() {
      const { drawer, loading, error, quote, cart } = this.data;
      if (!drawer || loading || this._opening) return;
      if (error || !quote) return this.refreshQuote();
      if (!sameCart(getApp().globalData.cart, cart)) return this.refreshCart();
      const coupon = getSelected();
      if (Date.parse(quote.expiresAt) <= Date.now() || quote.couponId !== (coupon && coupon.id)) {
        wx.showToast({ title: "报价已更新，请重新确认", icon: "none" });
        return this.refreshQuote();
      }
      if (!quote.eligible) return wx.showToast({ title: "请加购商品或选择月卡", icon: "none" });
      this._opening = true;
      wx.navigateTo({
        url: "/pages/checkout/checkout",
        fail: () => { this._opening = false; }
      });
    },
    // Only the immediately following checkout can read this in-memory preview.
    takeReview() {
      if (!this._opening) return null;
      this._opening = false;
      return { quote: this.data.quote, cart: this.data.cart };
    }
  };
}

module.exports = { cartPage };
