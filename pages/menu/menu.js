const { categories, packagingOptions, findFood } = require("../../data/menu");
const { MAX_QTY, calcTotal, calcCount, upsert, changeQty } = require("../../utils/cart");
const { normalizeKeyword, filterCategories, rememberSearch } = require("../../utils/search");
const { normalizeRoom } = require("../../utils/place");
const { pushRecentFood } = require("../../utils/recent");
const taste = require("../../utils/taste");
const { statusText, closedNotice } = require("../../utils/hours");
const { getSelected, couponLabel } = require("../../data/coupons");
const { fitToast } = require("../../utils/toast");
const { toCart, toGoods } = require("../../utils/nav");

Page({
  data: {
    categories,
    viewCats: categories,
    keyword: "",
    active: 0,
    intoView: "foodtype0",
    count: 0,
    total: "0.00",
    dormText: "未绑定宿舍床位 · 点此设置",
    cart: [],
    foodCounts: {},
    catCounts: {},
    banners: [
      { title: taste.hook, sub: "四人桶 39.9 · " + taste.delivery },
      { title: taste.pack, sub: "热食到床 · 封口贴防丢" },
      { title: "表白加购 1.99", sub: "可送到任意宿舍床位 · " + taste.priceHook }
    ],
    drawer: false,
    sheet: false,
    sheetFood: null,
    sheetNum: 1,
    sheetLine: "0.00",
    packOpts: [],
    tasteLine: taste.line,
    hoursText: statusText(),
    shopOpen: true,
    closedBanner: "",
    couponHint: "暂未选券",
    searchHistory: [],
    imgErr: {}
  },
  onImgErr(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.imgErr[id]) return;
    const imgErr = Object.assign({}, this.data.imgErr);
    imgErr[id] = true;
    this.setData({ imgErr });
  },
  onLoad(query) {
    if (query && query.cat) {
      const idx = categories.findIndex((c) => c.id === query.cat);
      if (idx >= 0) {
        this.setData({ active: idx, intoView: "foodtype" + idx });
      }
    }
  },
  onShow() {
    const a = getApp().globalData.address;
    const notice = closedNotice();
    this.setData({
      hoursText: statusText(),
      shopOpen: notice.open,
      closedBanner: notice.open ? "" : notice.content,
      dormText: a ? `${a.dorm} · ${normalizeRoom(a.room)}室 · ${a.bed}` : "未绑定宿舍床位 · 点此设置"
    });
    try {
      this.setData({ searchHistory: wx.getStorageSync("h404_search") || [] });
    } catch (e) {}
    this.refreshCart();
  },
  onNav(e) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ active: index, intoView: "foodtype" + index });
  },
  refreshCart() {
    const cart = (getApp().globalData.cart || []).map((i) => ({
      ...i,
      cartKey: i.cartKey || i.id,
      packs: i.packs || [],
      packsText: (i.packs || []).join(" · ")
    }));
    const foodCounts = {};
    cart.forEach((i) => {
      foodCounts[i.id] = (foodCounts[i.id] || 0) + i.num;
    });
    const catCounts = {};
    (this.data.viewCats || categories).forEach((c) => {
      catCounts[c.id] = c.foods.reduce((n, f) => n + (foodCounts[f.id] || 0), 0);
    });
    this.setData({
      cart,
      foodCounts,
      catCounts,
      count: calcCount(cart),
      total: calcTotal(cart).toFixed(2),
      drawer: calcCount(cart) === 0 ? false : this.data.drawer,
      couponHint: couponLabel(getSelected())
    });
  },
  openSheet(e) {
    const id = e.currentTarget.dataset.id;
    const food = findFood(id);
    if (!food) return;
    this._sheetLock = false;
    const packOpts = packagingOptions.map((p) => ({ ...p, on: !!p.default }));
    this.setData({
      sheet: true,
      sheetFood: food,
      sheetNum: 1,
      sheetLine: Number(food.price).toFixed(2),
      packOpts,
      drawer: false
    });
  },
  closeSheet() {
    this.setData({ sheet: false });
  },
  onPackToggle(e) {
    const id = (e.detail && e.detail.id) || (e.currentTarget && e.currentTarget.dataset.id);
    if (!id) return;
    this.togglePack({ currentTarget: { dataset: { id } } });
  },
  togglePack(e) {
    const id = e.currentTarget.dataset.id;
    const packOpts = this.data.packOpts.map((p) =>
      p.id === id ? { ...p, on: !p.on } : p
    );
    this.setData({ packOpts });
  },
  sheetMinus() {
    const n = Math.max(1, this.data.sheetNum - 1);
    this.setData({
      sheetNum: n,
      sheetLine: (n * Number(this.data.sheetFood.price)).toFixed(2)
    });
  },
  sheetPlus() {
    if (this.data.sheetNum >= MAX_QTY) {
      wx.showToast({ title: "最多" + MAX_QTY + "份", icon: "none" });
      return;
    }
    const n = this.data.sheetNum + 1;
    this.setData({
      sheetNum: n,
      sheetLine: (n * Number(this.data.sheetFood.price)).toFixed(2)
    });
  },
  blockIfClosed() {
    const notice = closedNotice();
    if (notice.open) return false;
    wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
    return true;
  },
  confirmSheet() {
    if (this._sheetLock) return;
    if (this.blockIfClosed()) return;
    this._sheetLock = true;
    const food = this.data.sheetFood;
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const packKey = packs.join("|");
    const cartKey = food.id + "::" + packKey;
    const app = getApp();
    const before = (app.globalData.cart || []).find((x) => (x.cartKey || x.id) === cartKey);
    const beforeNum = before ? Number(before.num) || 0 : 0;
    const capped = beforeNum + this.data.sheetNum > MAX_QTY;
    const cart = upsert(app.globalData.cart.slice(), {
      id: food.id,
      cartKey,
      name: food.name,
      price: food.price,
      emoji: food.emoji,
      packs,
      num: this.data.sheetNum
    });
    app.saveCart(cart);
    pushRecentFood(food);
    this.setData({ sheet: false });
    try {
      this.setData({ searchHistory: wx.getStorageSync("h404_search") || [] });
    } catch (e) {}
    this.refreshCart();
    try { wx.vibrateShort({ type: "light" }); } catch (e) {}
    wx.showToast({
      title: capped ? "最多" + MAX_QTY + "份" : fitToast("已加入", "success"),
      icon: capped ? "none" : "success"
    });
  },
  changeLine(e) {
    const { id, delta } = e.currentTarget.dataset;
    const app = getApp();
    const cart = app.globalData.cart.slice();
    let key = "";
    for (let i = cart.length - 1; i >= 0; i--) {
      if (cart[i].id === id) {
        key = cart[i].cartKey || cart[i].id;
        break;
      }
    }
    if (!key) return;
    app.saveCart(changeQty(cart, key, delta));
    this.refreshCart();
  },
  onDrawerChange(e) {
    const { key, delta } = e.detail || {};
    if (!key) return;
    const app = getApp();
    const cart = changeQty(app.globalData.cart.slice(), key, delta);
    app.saveCart(cart);
    try {
      this.setData({ searchHistory: wx.getStorageSync("h404_search") || [] });
    } catch (e) {}
    this.refreshCart();
  },
  changeKey(e) {
    const { key, delta } = e.currentTarget.dataset;
    const app = getApp();
    const cart = changeQty(app.globalData.cart.slice(), key, delta);
    app.saveCart(cart);
    try {
      this.setData({ searchHistory: wx.getStorageSync("h404_search") || [] });
    } catch (e) {}
    this.refreshCart();
  },
  clearCart() {
    getApp().saveCart([]);
    try {
      this.setData({ searchHistory: wx.getStorageSync("h404_search") || [] });
    } catch (e) {}
    this.refreshCart();
  },
  toggleDrawer() {
    if (this.data.count <= 0) return;
    const open = !this.data.drawer;
    if (open) { try { wx.vibrateShort({ type: "light" }); } catch (e) {} }
    this.setData({ drawer: open, sheet: false });
  },
  goCartPage() {
    this.setData({ drawer: false });
    toCart();
  },
  goCheckout() {
    if (this.blockIfClosed()) return;
    const a = getApp().globalData.address;
    if (!a) {
      wx.navigateTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  },
  clearHist() {
    try { wx.removeStorageSync("h404_search"); } catch (e) {}
    this.setData({ searchHistory: [] });
  },
  tapHist(e) {
    this.applyKeyword(e.currentTarget.dataset.k || "");
  },
  clearSearch() {
    this.applyKeyword("");
  },
  applyKeyword(raw) {
    const keyword = normalizeKeyword(raw);
    if (!keyword) {
      this.setData({ keyword: "", viewCats: categories, active: 0, intoView: "foodtype0" });
      return;
    }
    this.setData({
      keyword: keyword,
      viewCats: filterCategories(categories, keyword),
      active: 0,
      intoView: "foodtype0"
    });
  },
  onSearch(e) {
    this.applyKeyword(e.detail && e.detail.value);
  },
  onSearchConfirm(e) {
    const keyword = normalizeKeyword(e.detail && e.detail.value);
    this.applyKeyword(keyword);
    if (!keyword) return;
    let hist = [];
    try { hist = wx.getStorageSync("h404_search") || []; } catch (err) {}
    hist = rememberSearch(hist, keyword);
    try { wx.setStorageSync("h404_search", hist); } catch (err) {}
    this.setData({ searchHistory: hist });
  },
  onListScroll(e) {
    // lightweight sticky active: based on scrollTop thresholds per block approx 280px
    const top = e.detail.scrollTop || 0;
    const approx = Math.min(this.data.viewCats.length - 1, Math.floor(top / 280));
    if (approx !== this.data.active && approx >= 0) {
      this.setData({ active: approx });
    }
  },
  goGoods(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    toGoods(id);
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  }
});
