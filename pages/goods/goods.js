const { findFood, foodImage, packagingOptions } = require("../../data/menu");
const { MAX_QTY, upsert } = require("../../utils/cart");
const { closedNotice } = require("../../utils/hours");
const { pushRecentFood } = require("../../utils/recent");
const { describeGoods } = require("../../utils/goodsState");
const { shareCard } = require("../../utils/share");
const { fitToast } = require("../../utils/toast");
const { toMenu } = require("../../utils/nav");

Page({
  data: {
    food: null,
    num: 1,
    line: "0.00",
    packOpts: [],
    imgErr: false,
    shopOpen: true,
    closedBanner: "",
    missingTitle: "这道餐不在菜单里",
    missingSub: "回菜单再选"
  },
  onImgErr() {
    this.setData({ imgErr: true });
  },
  onHide() { clearTimeout(this._backTimer); },
  onUnload() { clearTimeout(this._backTimer); },
  onShow() {
    this._adding = false;
    getApp().selectCart("hot_food");
    const notice = closedNotice();
    this.setData({ shopOpen: notice.open, closedBanner: notice.open ? "" : notice.content });
  },
  onLoad(q) {
    const food = findFood(q && q.id);
    const view = describeGoods(food);
    if (!view.ok) {
      this.setData({ food: null, missingTitle: view.title, missingSub: view.sub });
      wx.setNavigationBarTitle({ title: "菜单里没有" });
      return;
    }
    const packOpts = food.single ? [] : packagingOptions.map((p) => ({ ...p, on: !!p.default }));
    this.setData({
      food,
      imageSrc: foodImage(food.id),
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
    if (this.data.num >= MAX_QTY) {
      wx.showToast({ title: "最多" + MAX_QTY + "份", icon: "none" });
      return;
    }
    const num = this.data.num + 1;
    this.setData({ num, line: (num * Number(this.data.food.price)).toFixed(2) });
  },
  onShareAppMessage() {
    const food = this.data.food;
    if (!food) return shareCard("goods");
    return shareCard("goods", food);
  },
  goMenu() {
    toMenu();
  },
  add() {
    if (this._adding || !this.data.food) return;
    const notice = closedNotice();
    if (!notice.open) {
      wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
      return;
    }
    this._adding = true;
    const food = this.data.food;
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const cartKey = food.id + "::" + packs.join("|");
    const app = getApp();
    const before = (app.globalData.cart || []).find((x) => (x.cartKey || x.id) === cartKey);
    const beforeNum = before ? Number(before.num) || 0 : 0;
    const capped = beforeNum + this.data.num > MAX_QTY;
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
    wx.showToast({
      title: capped ? "最多" + MAX_QTY + "份" : fitToast("已加入", "success"),
      icon: capped ? "none" : "success"
    });
    this._backTimer = setTimeout(() => wx.navigateBack({ fail: () => toMenu() }), 400);
  }
});
