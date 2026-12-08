const { findFood, packagingOptions } = require("../../data/menu");
const { upsert } = require("../../utils/cart");
const { isOpen, statusText } = require("../../utils/hours");
const { pushRecentFood } = require("../../utils/recent");
const { shareCard } = require("../../utils/share");

Page({
  data: {
    food: null,
    num: 1,
    line: "0.00",
    packOpts: [],
    imgErr: false
  },
  onImgErr() {
    this.setData({ imgErr: true });
  },
  onLoad(q) {
    const food = findFood(q.id);
    if (!food) {
      wx.showToast({ title: "商品不存在", icon: "none" });
      return;
    }
    const packOpts = packagingOptions.map((p) => ({ ...p, on: !!p.default }));
    this.setData({
      food,
      packOpts,
      line: Number(food.price).toFixed(2)
    });
    wx.setNavigationBarTitle({ title: food.name });
  },
  onPackToggle(e) {
    const id = (e.detail && e.detail.id) || e.currentTarget.dataset.id;
    this.togglePack({ currentTarget: { dataset: { id } } });
  },
  togglePack(e) {
    const id = e.currentTarget.dataset.id;
    const packOpts = this.data.packOpts.map((p) =>
      p.id === id ? { ...p, on: !p.on } : p
    );
    this.setData({ packOpts });
  },
  minus() {
    const num = Math.max(1, this.data.num - 1);
    this.setData({ num, line: (num * Number(this.data.food.price)).toFixed(2) });
  },
  plus() {
    const num = this.data.num + 1;
    this.setData({ num, line: (num * Number(this.data.food.price)).toFixed(2) });
  },
  add() {
    if (!isOpen()) {
      wx.showModal({ title: "当前已打烊", content: statusText(), showCancel: false });
      return;
    }
    const food = this.data.food;
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const cartKey = food.id + "::" + packs.join("|");
    const app = getApp();
    const cart = upsert(app.globalData.cart.slice(), {
      id: food.id,
      cartKey,
      name: food.name,
      price: food.price,
      emoji: food.emoji,
      packs,
      num: this.data.num
    });
    app.saveCart(cart);
    pushRecentFood(food);
    try { wx.vibrateShort({ type: "light" }); } catch (e) {}
    wx.showToast({ title: "已加入", icon: "success" });
    setTimeout(() => wx.navigateBack({ fail: () => wx.navigateTo({ url: "/pages/menu/menu" }) }), 400);
  },
  onShareAppMessage() {
    const food = this.data.food;
    if (!food) return shareCard("menu");
    return shareCard("goods", food);
  }
});
