const { toMenu } = require("../utils/nav");
Component({
  data: { selected: 0, cartCount: 0 },
  lifetimes: {
    attached() { this.pullCart(); },
  },
  pageLifetimes: {
    show() { this.pullCart(); }
  },
  methods: {
    openMenu() { toMenu(); },
    pullCart() {
      try {
        const cart = (getApp().globalData && getApp().globalData.cart) || wx.getStorageSync("h404_cart") || [];
        const cartCount = cart.reduce((n, i) => n + (i.num || 0), 0);
        this.setData({ cartCount });
      } catch (e) {}
    },
    switchTab(e) {
      const { path, index } = e.currentTarget.dataset;
      wx.switchTab({ url: path });
      this.setData({ selected: Number(index) });
      this.pullCart();
    }
  }
});
