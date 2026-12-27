const { foods, variant } = require("./catalog");
const { changeQty, upsert } = require("../../utils/cart");
const storeActions = require("./store-actions");

const pairings = {
  "01-coca-cola-sugar": ["03-lays-chips", "04-konjac-shuang", "08-yigencong"],
  "02-coca-cola-zero": ["03-lays-chips", "04-konjac-shuang", "08-yigencong"],
  "03-lays-chips": ["01-coca-cola-sugar", "04-konjac-shuang", "09-mimi-shrimp"],
  "04-konjac-shuang": ["01-coca-cola-sugar", "03-lays-chips", "06-tongyi-noodles"],
  "05-qiehuang-noodles": ["07-shuanghui-sausage", "04-konjac-shuang", "01-coca-cola-sugar"],
  "06-tongyi-noodles": ["07-shuanghui-sausage", "01-coca-cola-sugar", "03-lays-chips"],
  "07-shuanghui-sausage": ["06-tongyi-noodles", "05-qiehuang-noodles"],
  "08-yigencong": ["01-coca-cola-sugar", "03-lays-chips"],
  "09-mimi-shrimp": ["01-coca-cola-sugar", "03-lays-chips"]
};
const brands = ["可口可乐", "可口可乐", "乐事", "", "茄皇", "统一", "双汇", "", "咪咪"];
const sizes = ["500ml", "500ml", "30g", "", "", "袋装（配碗）", "35g"];
const details = Object.fromEntries(foods.map((product, index) => [
  product.id,
  {
    product,
    recommendations: pairings[product.id.slice(5)].map(key => foods.find(food => food.id === "shop-" + key)),
    attributes: [
      { label: "商品名称", value: product.name },
      { label: "商品品牌", value: brands[index] },
      { label: "商品规格", value: sizes[index] },
      { label: "商品口味", value: product.flavors.join("、") },
      { label: "商品特色", value: product.tag }
    ].filter(attribute => attribute.value)
  }
]));

Page({
  ...storeActions,
  data: {
    product: null, recommendations: [], attributes: [], reviews: [],
    selectedFlavor: 0, selectedQty: 0, flavorText: "",
    sticky: false, section: "product", navTop: 20, navRow: 44,
    navHeight: 64, navRight: 108,
    food: null, cart: [], counts: {}, count: 0, drawer: false
  },
  onLoad({ id }) {
    const detail = Object.prototype.hasOwnProperty.call(details, id) ? details[id] : null;
    const window = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const status = window.statusBarHeight || 20;
    const hasCapsule = capsule && capsule.height > 0 && capsule.top >= status && capsule.left > 0;
    const navTop = hasCapsule ? capsule.top : status + 4;
    const navRow = hasCapsule ? capsule.height : 36;
    const navHeight = navTop + navRow + Math.max(4, navTop - status);
    const navRight = hasCapsule ? window.windowWidth - capsule.left + 8 : 108;
    this.windowHeight = window.windowHeight;
    this.stickyAt = Math.max(navHeight, window.windowWidth * 0.6);
    this.setData({ ...detail, navTop, navRow, navHeight, navRight });
  },
  onShow() { return this.showCart(); },
  onReady() { storeActions.onReady.call(this); this.measureSections(); },
  refreshCart() {
    const pending = storeActions.refreshCart.call(this);
    this.updateSelection(this.data.selectedFlavor);
    return pending;
  },
  updateSelection(index) {
    const { product, cart } = this.data;
    if (!product) return;
    const choice = variant(product, index);
    const line = cart.find(item => item.cartKey === choice.cartKey);
    const spec = this.data.attributes.find(attribute => attribute.label === "商品规格");
    this.setData({
      selectedFlavor: index,
      selectedQty: line ? line.num : 0,
      flavorText: choice.packs[0] || (spec ? spec.value : "")
    });
  },
  selectFlavor(e) { this.updateSelection(Number(e.currentTarget.dataset.index)); },
  adjustProduct(e) {
    const delta = Number(e.currentTarget.dataset.delta);
    const choice = variant(this.data.product, this.data.selectedFlavor);
    const cart = getApp().globalData.cart.slice();
    this.save(delta > 0 ? upsert(cart, choice) : changeQty(cart, choice.cartKey, delta));
  },
  addRecommendation(e) {
    const product = foods.find(food => food.id === e.currentTarget.dataset.id);
    if (product.flavors.length) return this.openOptions(e);
    this.save(upsert(getApp().globalData.cart.slice(), variant(product)));
  },
  back() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.redirectTo({ url: "/pages/store/store" });
  },
  noop() {},
  measureSections(callback) {
    if (!this.data.product) return;
    const query = wx.createSelectorQuery();
    query.select("#pairings").boundingClientRect();
    query.select("#reviews").boundingClientRect();
    query.select("#detail-content").boundingClientRect();
    query.selectViewport().scrollOffset();
    query.exec(([pairings, reviews, content, viewport]) => {
      if (!pairings || !content || !viewport) return;
      const offset = viewport.scrollTop;
      const maxScroll = Math.max(0, Math.floor(content.bottom + offset - this.windowHeight));
      this.maxScroll = maxScroll;
      const target = rect => Math.max(0, Math.min(Math.floor(rect.top + offset - this.data.navHeight), maxScroll));
      this.sectionOffsets = { pairings: target(pairings) };
      if (reviews) this.sectionOffsets.reviews = target(reviews);
      this.onPageScroll({ scrollTop: offset });
      if (callback) callback();
    });
  },
  onPageScroll({ scrollTop }) {
    // Leave room for the product tab before the pairing target on short pages.
    const threshold = Math.min(this.stickyAt, Math.floor((this.maxScroll ?? Infinity) * 0.8));
    const sticky = Boolean(this.data.product && scrollTop > 0 && scrollTop >= threshold);
    const offsets = this.sectionOffsets || {};
    let section = "product";
    if (sticky && scrollTop + 1 >= offsets.pairings) section = "pairings";
    if (sticky && scrollTop + 1 >= offsets.reviews) section = "reviews";
    if (sticky !== this.data.sticky || section !== this.data.section) {
      this.setData({ sticky, section });
    }
  },
  jumpTo(e) {
    const { section } = e.currentTarget.dataset;
    const scrollTo = scrollTop => {
      // A short jump near the bottom may not emit a final scroll event.
      this.setData({ sticky: section !== "product", section });
      wx.pageScrollTo({ scrollTop, duration: 0 });
    };
    if (section === "product") return scrollTo(0);
    this.measureSections(() => {
      const scrollTop = this.sectionOffsets[section];
      if (scrollTop !== undefined) scrollTo(scrollTop);
    });
  }
});
