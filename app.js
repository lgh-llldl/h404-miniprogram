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
    const cart = wx.getStorageSync("h404_cart") || [];
    const address = wx.getStorageSync("h404_address") || null;
    this.globalData.cart = cart;
    this.globalData.address = address;
    if (!wx.getStorageSync("h404_pack_opts")) {
      wx.setStorageSync("h404_pack_opts", { face: true, sauce: true, fries: true, seal: true });
    }
  },
  saveCart(cart) {
    this.globalData.cart = cart;
    wx.setStorageSync("h404_cart", cart);
  },
  saveAddress(address) {
    this.globalData.address = address;
    wx.setStorageSync("h404_address", address);
  }
});
