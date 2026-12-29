const { isStoreLine, storeOnly } = require("./utils/cart");

App({
  globalData: {
    brand: "H404",
    hook: "崩溃星期三",
    taste: require("./utils/taste"),
    dormCount: 4,
    cart: [],
    address: null
  },
  onLaunch() {
    require("./utils/phoneTest").clean(wx);
    require("./utils/auth").restoreCustomerCache(wx);
    const cart = wx.getStorageSync("h404_cart") || [];
    const address = wx.getStorageSync("h404_address") || null;
    // Split older mixed bags once, preserving both sets of SKU options.
    const saved = wx.getStorageSync("h404_carts") || {};
    this.globalData.carts = {
      hot_food: saved.hot_food || cart.filter(i => !isStoreLine(i)),
      convenience: saved.convenience || cart.filter(isStoreLine)
    };
    this.selectCart(saved.selected || (storeOnly(cart) ? "convenience" : "hot_food"));
    this.globalData.address = address;
    if (!wx.getStorageSync("h404_pack_opts")) {
      wx.setStorageSync("h404_pack_opts", { face: true, sauce: true, fries: true, seal: true });
    }
  },
  selectCart(channel) {
    this.globalData.channel = channel;
    this.saveCart(this.globalData.carts[channel]);
  },
  saveCart(cart) {
    const data = this.globalData;
    data.carts[data.channel] = cart;
    wx.setStorageSync("h404_carts", { ...data.carts, selected: data.channel });
    this.globalData.cart = cart;
    wx.setStorageSync("h404_cart", cart);
  },
  saveAddress(address) {
    this.globalData.address = address;
    wx.setStorageSync("h404_address", address);
  }
});
