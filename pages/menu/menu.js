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

// Menu thumbnails are independent of the original detail and order illustrations.
const photos = {
  "bucket-4": "/assets/menu/bucket-4.jpg",
  couple: "/assets/menu/couple.jpg",
  "wed-solo": "/assets/menu/wed-solo.jpg",
  solo: "/assets/menu/solo.jpg",
  wedges: "/assets/menu/wedges.jpg",
  "fries-l": "/assets/menu/fries-l.jpg",
  nuggets: "/assets/menu/nuggets.jpg",
  "floor-party": "/assets/menu/floor-party.jpg",
  "night-fix": "/assets/menu/night-fix.jpg",
  confess: "/pages/orders/envelope-love.png",
  "sauce-extra": "/assets/menu/sauce-extra.jpg",
  "drink-tea": "/assets/menu/drink-tea.jpg",
  "drink-cola": "/assets/menu/drink-cola.jpg"
};

function offer(foodId, title, sub, action) {
  const food = findFood(foodId);
  return food && { foodId, title, sub, action, price: food.price };
}

Page({
  data: {
    categories,
    photos,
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
      offer("bucket-4", taste.hook, "崩溃四人桶 · 寝室分享餐", "立即加购"),
      { title: taste.pack, sub: "热食到床 · 封口贴防丢", action: "查看包装" },
      offer("confess", "表白加购", "附纸条备注 · 送到宿舍床位", "去加购")
    ].filter(Boolean),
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
  onReady() {
    this.measureSections();
  },
  onResize() {
    this.measureSections();
  },
  measureSections() {
    // Relative offsets are stable even if the list is already scrolled.
    const query = wx.createSelectorQuery().in(this);
    query.select(".list").boundingClientRect();
    query.selectAll(".block").boundingClientRect();
    query.exec(([list, blocks]) => {
      if (!list || !blocks || !blocks.length) return;
      this._viewHeight = list.height;
      this._starts = blocks.map(block => block.top - blocks[0].top);
    });
  },
  tapBanner(e) {
    const id = e.currentTarget.dataset.id;
    if (id) this.openSheet(e);
    else wx.navigateTo({ url: "/pages/packaging/packaging" });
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
    if (!this.data.viewCats[index]) return;
    this.setData({ active: index, intoView: "" }, () => {
      this.setData({ intoView: "foodtype" + index });
    });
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
    if (!this.data.count) {
      wx.showToast({ title: "请先选择餐品", icon: "none" });
      return;
    }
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
    this._starts = null;
    this.setData({
      keyword,
      viewCats: filterCategories(categories, keyword),
      active: 0,
      intoView: ""
    }, () => {
      if (this.data.viewCats.length) this.setData({ intoView: "foodtype0" });
      this.refreshCart();
      this.measureSections();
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
    const starts = this._starts;
    if (!starts || starts.length !== this.data.viewCats.length) return;
    const { scrollTop, scrollHeight } = e.detail;
    let index = 0;
    if (scrollTop > 1 && scrollTop + this._viewHeight >= scrollHeight - 2) {
      index = starts.length - 1;
    } else {
      while (index + 1 < starts.length && starts[index + 1] <= scrollTop + 2) index++;
    }
    if (index !== this.data.active) this.setData({ active: index });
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
