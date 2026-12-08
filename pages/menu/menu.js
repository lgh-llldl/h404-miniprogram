const { categories, packagingOptions, findFood } = require("../../data/menu");
const { calcCount, upsert, changeQty } = require("../../utils/cart");
const { pushRecentFood } = require("../../utils/recent");
const taste = require("../../utils/taste");
const { isOpen, statusText } = require("../../utils/hours");
const { getSelected } = require("../../data/coupons");
const { quote } = require("../../utils/quote");
const { filterMenu, countFoods, rememberSearch, recentAside, HOT_WORDS } = require("../../utils/search");
const { shareCard } = require("../../utils/share");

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
    couponHint: "暂未选券",
    searchHistory: [],
    histChips: [],
    hotWords: HOT_WORDS,
    hitCount: 0,
    resultHint: "",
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
  onReady() {
    this.measureSections();
  },
  onShow() {
    const a = getApp().globalData.address;
    let searchHistory = [];
    try { searchHistory = wx.getStorageSync("h404_search") || []; } catch (e) {}
    this.setData({
      hoursText: statusText(),
      dormText: a ? `${a.dorm} · ${a.room}室 · ${a.bed}` : "未绑定宿舍床位 · 点此设置",
      searchHistory,
      histChips: recentAside(searchHistory, HOT_WORDS)
    });
    this.refreshCart();
    this.measureSections();
  },
  onNav(e) {
    const index = Number(e.currentTarget.dataset.index);
    this._navLock = Date.now();
    this.setData({ intoView: "" }, () => {
      this.setData({ active: index, intoView: "foodtype" + index });
    });
  },
  refreshCart() {
    const cart = (getApp().globalData.cart || []).map((i) => ({
      ...i,
      cartKey: i.cartKey || i.id,
      packs: i.packs || [],
      packsText: (i.packs || []).join(" · "),
      line: (Number(i.price) * Number(i.num)).toFixed(2)
    }));
    const foodCounts = {};
    cart.forEach((i) => {
      foodCounts[i.id] = (foodCounts[i.id] || 0) + i.num;
    });
    const catCounts = {};
    (this.data.viewCats || categories).forEach((c) => {
      catCounts[c.id] = c.foods.reduce((n, f) => n + (foodCounts[f.id] || 0), 0);
    });
    const selected = getSelected();
    const priced = quote({ items: cart, coupon: selected, weekday: new Date().getDay() });
    this.setData({
      cart,
      foodCounts,
      catCounts,
      count: calcCount(cart),
      total: priced.payText,
      drawer: calcCount(cart) === 0 ? false : this.data.drawer,
      couponHint: selected ? priced.couponReason : "暂未选券"
    });
  },
  openSheet(e) {
    const id = e.currentTarget.dataset.id;
    const food = findFood(id);
    if (!food) return;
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
    const n = this.data.sheetNum + 1;
    this.setData({
      sheetNum: n,
      sheetLine: (n * Number(this.data.sheetFood.price)).toFixed(2)
    });
  },
  confirmSheet() {
    if (typeof isOpen === "function" && !isOpen()) {
      wx.showModal({ title: "当前已打烊", content: statusText(), showCancel: false });
      return;
    }
    const food = this.data.sheetFood;
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const packKey = packs.join("|");
    const cartKey = food.id + "::" + packKey;
    const app = getApp();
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
    wx.showToast({ title: "已加入", icon: "success" });
  },
  changeLine(e) {
    const { id, delta } = e.currentTarget.dataset;
    const app = getApp();
    let cart = app.globalData.cart.slice();
    // decrease from last matching line
    const idxs = [];
    cart.forEach((x, i) => {
      if (x.id === id) idxs.push(i);
    });
    if (!idxs.length) return;
    const i = idxs[idxs.length - 1];
    cart[i].num += Number(delta);
    if (cart[i].num <= 0) cart.splice(i, 1);
    app.saveCart(cart);
    try {
      this.setData({ searchHistory: wx.getStorageSync("h404_search") || [] });
    } catch (e) {}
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
    const that = this;
    wx.showModal({
      title: "清空已选",
      content: "袋子里的餐会全部移除",
      confirmText: "清空",
      success(res) {
        if (!res.confirm) return;
        getApp().saveCart([]);
        that.refreshCart();
      }
    });
  },
  toggleDrawer() {
    if (this.data.count <= 0) return;
    const open = !this.data.drawer;
    if (open) { try { wx.vibrateShort({ type: "light" }); } catch (e) {} }
    this.setData({ drawer: open, sheet: false });
  },
  goCoupons() {
    wx.navigateTo({ url: "/pages/coupons/coupons?from=menu" });
  },
  goCheckout() {
    const a = getApp().globalData.address;
    if (!a) {
      wx.navigateTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  },
  clearHist() {
    try { wx.removeStorageSync("h404_search"); } catch (e) {}
    this.setData({ searchHistory: [], histChips: [] });
  },
  commitSearch(word) {
    const q = String(word || "").trim();
    if (!q) return;
    let hist = [];
    try { hist = wx.getStorageSync("h404_search") || []; } catch (e) {}
    hist = rememberSearch(hist, q);
    try { wx.setStorageSync("h404_search", hist); } catch (e) {}
    this.setData({ searchHistory: hist, histChips: recentAside(hist, HOT_WORDS) });
  },
  tapHist(e) {
    const keyword = e.currentTarget.dataset.k;
    this.commitSearch(keyword);
    this.applyKeyword(keyword);
  },
  clearSearch() {
    this.applyKeyword("");
  },
  onSearch(e) {
    this.applyKeyword((e.detail && e.detail.value) || "");
  },
  onSearchConfirm(e) {
    this.commitSearch((e.detail && e.detail.value) || "");
  },
  applyKeyword(raw) {
    const shown = String(raw || "");
    const kw = shown.trim();
    const viewCats = filterMenu(categories, kw);
    const hitCount = countFoods(viewCats);
    const changed = kw !== (this._kw || "");
    this._kw = kw;
    const patch = {
      keyword: shown,
      viewCats,
      hitCount,
      resultHint: kw && hitCount ? "找到 " + hitCount + " 件" : ""
    };
    if (changed) {
      patch.active = 0;
      patch.intoView = "";
      this._navLock = Date.now();
    }
    this.setData(patch, () => {
      if (changed) this.setData({ intoView: viewCats.length ? "foodtype0" : "" });
      this.refreshCart();
      this.measureSections();
    });
  },
  measureSections() {
    setTimeout(() => {
      const query = wx.createSelectorQuery();
      query.selectAll(".block").boundingClientRect();
      query.select(".list").boundingClientRect();
      query.select(".list").scrollOffset();
      query.exec((res) => {
        const blocks = (res && res[0]) || [];
        const list = res && res[1];
        const scroll = res && res[2];
        if (!list || !blocks.length) {
          this._offsets = [];
          return;
        }
        const base = (scroll && scroll.scrollTop) || 0;
        this._offsets = blocks.map((b) => b.top - list.top + base);
      });
    }, 60);
  },
  onListScroll(e) {
    const top = (e.detail && e.detail.scrollTop) || 0;
    if (Date.now() - (this._navLock || 0) < 480) return;
    const offs = this._offsets || [];
    if (!offs.length) return;
    let active = 0;
    const mark = top + 8;
    for (let i = 0; i < offs.length; i++) {
      if (mark >= offs[i]) active = i;
    }
    if (active !== this.data.active) this.setData({ active });
  },
  onShareAppMessage() {
    if (String(this.data.keyword || "").trim()) return shareCard("menu");
    const cat = this.data.viewCats[this.data.active];
    return shareCard("menu", cat ? { cat: cat.id, catName: cat.name } : {});
  },
  goGoods(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/goods/goods?id=" + id });
  },
  goAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
  }
});
