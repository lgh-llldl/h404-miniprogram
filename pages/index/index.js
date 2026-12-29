const taste = require("../../utils/taste");
const { statusText, isOpen } = require("../../utils/hours");
const { claimedCount } = require("../../data/coupons");
const { getRecentFoods } = require("../../utils/recent");
const { shareCard } = require("../../utils/share");
const { toMenu, toGoods, goodsUrl } = require("../../utils/nav");
const { normalizeRoom } = require("../../utils/place");
const { startReorder } = require("../../utils/reorder");
const bg = require("../../data/homeBackground");
const { findFood } = require("../../data/menu");
const preferenceKey = "h404_home_partner";

function recommendation(item) {
  const food = findFood(item.foodId);
  const [x, y] = item.focus;
  return Object.assign({}, item, {
    foodId: food ? food.id : "",
    targetName: food ? food.name : (item.menuCat ? "查看人气热卖" : ""),
    // Overscan the repaired outer edges slightly. The focus controls the crop in both axes.
    crop: "left:" + (-0.02 * x) + "%;top:" + (-0.02 * y) + "%;"
  });
}

// The body stage is widened by STAGE_PAD on the left and right so hair beside the old
// 380rpx stage is not clipped; its bottom stays on the food-card top.
const STAGE_PAD = 40;

function placeCharacter(item) {
  const { left, right } = item.anchors;
  const [x, y, width, height] = item.canvasRect;
  const unit = 380 / 432 * item.scale;
  const center = (left[0] + right[0]) / 2;
  const edge = (left[1] + right[1]) / 2;
  function box(l, t, w, h, pad) {
    return "left:" + (181 + pad + (l - center) * unit) + "rpx;top:" + ((t - edge) * unit) +
      "rpx;width:" + w * unit + "rpx;height:" + h * unit + "rpx;";
  }
  return Object.assign({}, item, {
    bodyStyle: box(x, y, width, height, STAGE_PAD),
    handsStyle: box(x, y, width, height, 0)
  });
}

const slides = (bg.preview ? bg.promos : [bg.original]).map(recommendation);
const dwellMs = 4000;
const bounceMs = 420;
const transitionMs = 500;

const characters = bg.characters.filter(c => bg.preview || !c.placeholder).map(placeCharacter);

const initialPromo = Math.max(0, slides.findIndex(item => item.key === "cheese-noodles"));
const initialPartner = characters.find(item => item.id === (bg.preview ? "blue-maid" : "doubao")) || characters[0];

function readChrome() {
  let statusBar = 20;
  let navBar = 44;
  let capsulePad = 96;
  let windowWidth = 375;
  try {
    const sys = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync();
    windowWidth = sys.windowWidth || 375;
    statusBar = sys.statusBarHeight || 20;
    const menu = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    if (menu && menu.width && menu.left > 0) {
      const next = (menu.top - statusBar) * 2 + menu.height;
      if (next >= 32 && next <= 96) navBar = next;
      capsulePad = Math.max(12, windowWidth - menu.left + 8);
    }
  } catch (e) {}
  return { statusBar: statusBar, navBar: navBar, capsulePad: capsulePad, windowWidth: windowWidth };
}

Page({
  data: {
    slides,
    promo: slides[initialPromo],
    promoIndex: initialPromo,
    transitionMs,
    ad: bg.preview && bg.ad.enabled && bg.ad.pairs.length ? bg.ad : null,
    adPlaying: false, adIndex: 0,
    characters,
    partner: initialPartner,
    switchMode: bg.switchMode,
    ready: {},
    canSwitch: false,
    pickerOpen: false,
    bouncing: false,
    navSolid: false,
    statusBar: 20,
    navBar: 44,
    capsulePad: 96,
    windowWidth: 375,
    dormText: "未绑定宿舍床位 · 点此设置",
    lastOrder: null,
    recentFood: null,
    tasteLine: taste.line,
    nightHint: false,
    couponCount: 0,
    hoursText: statusText(),
    shopOpen: true,
    annText: taste.hook + " · " + taste.priceHook,
    bound: false,
    boundMark: "H",
    memberTitle: "绑定床位，热食交到手",
    memberSub: "先写楼栋、寝室和床",
    bedShort: "—",
    couponText: "—",
    orderShort: "—"
  },
  onLoad() {
    this._loaded = {};
    this._promoLoaded = {};
    this.setData(readChrome());
    // Automator previews never read or overwrite the user's local choice.
    if (!bg.preview && bg.switchMode !== "off") {
      try { this._preferred = wx.getStorageSync(preferenceKey); } catch (e) {}
    }
  },
  onPageScroll(e) {
    const navSolid = e.scrollTop > 2;
    if (navSolid !== this.data.navSolid) this.setData({ navSolid });
  },
  onHide() {
    this._visible = false;
    if (this.data.adPlaying) this.setData({ adPlaying: false });
    this._touching = false;
    this.stopPromoTimer();
  },
  onUnload() {
    this.onHide();
    clearTimeout(this._swapTimer);
  },
  stopPromoTimer() {
    clearTimeout(this._promoTimer);
    this._promoTimer = null;
  },
  nextPromoIndex() {
    return (this.data.promoIndex + 1) % slides.length;
  },
  schedulePromo(extraMs = 0) {
    this.stopPromoTimer();
    if (!this._visible || this._paused || this._touching || slides.length < 2) return;
    // All local slides stay mounted. Never auto-advance into an undecoded neighbour.
    if (!this._promoLoaded[this.data.promoIndex] || !this._promoLoaded[this.nextPromoIndex()]) return;
    this._promoTimer = setTimeout(() => this.selectPromo(this.nextPromoIndex()), dwellMs + extraMs);
  },
  onPromoLoad(e) {
    this._promoLoaded[e.currentTarget.dataset.index] = true;
    if (this._promoTimer == null) this.schedulePromo();
  },
  selectPromo(index) {
    if (index === this.data.promoIndex) return;
    this.setData({ promoIndex: index, promo: slides[index] });
    // Fallback for hosts that omit animationfinish. Normally the event starts the full dwell.
    this.schedulePromo(transitionMs);
  },
  onPromoChange(e) {
    const { current, source } = e.detail;
    if (source === "touch" && slides[current]) this.selectPromo(current);
  },
  onPromoFinish(e) {
    if (e.detail.current === this.data.promoIndex) this.schedulePromo();
  },
  onPromoTouchStart() {
    this._touching = true;
    this.stopPromoTimer();
  },
  onPromoTouchEnd() {
    this._touching = false;
    this.schedulePromo();
  },
  v2PreviewSetPromo(index) {
    if (!bg.preview || !Number.isInteger(index) || !slides[index]) return false;
    this.selectPromo(index);
    return true;
  },
  v2PreviewCarouselPause() {
    if (!bg.preview) return false;
    this._paused = true;
    this.stopPromoTimer();
    return true;
  },
  v2PreviewCarouselResume() {
    if (!bg.preview) return false;
    this._paused = false;
    this.schedulePromo();
    return true;
  },
  v2PreviewSetSwitchMode(mode) {
    if (!bg.preview || ["off", "A", "B"].indexOf(mode) < 0) return false;
    clearTimeout(this._swapTimer);
    this._busy = false;
    this.setData({ switchMode: mode, pickerOpen: false, bouncing: false, partner: initialPartner });
    return true;
  },
  onArtLoad(e) { this.updateArt(e, true); },
  onArtError(e) { this.updateArt(e, false); },
  updateArt(e, loaded) {
    const { id, part } = e.currentTarget.dataset;
    const state = this._loaded[id] || (this._loaded[id] = {});
    state[part] = loaded;
    const available = !!(state.body && state.hands);
    if (available === !!this.data.ready[id]) return;
    const ready = Object.assign({}, this.data.ready, { [id]: available });
    const patch = { ready, canSwitch: characters.filter(c => ready[c.id]).length > 1 };
    if (available && this._preferred === id) patch.partner = characters.find(c => c.id === id);
    if (!available && this.data.partner.id === id) patch.partner = characters[0];
    if (!patch.canSwitch) patch.pickerOpen = false;
    this.setData(patch);
  },
  tapCharacter() {
    const { switchMode, partner, ready } = this.data;
    if (this._busy || switchMode === "off" || !ready[partner.id]) return;
    if (switchMode === "B") {
      if (characters.filter(c => ready[c.id]).length > 1) this.setData({ pickerOpen: true });
      return;
    }
    // Cycle forward through the list, looping back to the first character.
    const start = characters.indexOf(characters.find(c => c.id === partner.id));
    for (let step = 1; step < characters.length; step++) {
      const next = characters[(start + step) % characters.length];
      if (ready[next.id]) {
        this.swapPartner(next);
        return;
      }
    }
  },
  closePicker() {
    this.setData({ pickerOpen: false });
  },
  pickPartner(e) {
    if (!this.data.pickerOpen || this.data.switchMode !== "B") return;
    this.closePicker();
    this.swapPartner(characters.find(c => c.id === e.currentTarget.dataset.id));
  },
  swapPartner(next) {
    if (!next || this._busy || !this.data.ready[next.id] || next.id === this.data.partner.id) return;
    this._busy = true;
    this._preferred = "";
    // Swap instantly (no fade, no slide) and bounce the new character upward once.
    this.setData({ partner: next, bouncing: true });
    if (!bg.preview && bg.switchMode !== "off") {
      try { wx.setStorageSync(preferenceKey, next.id); } catch (e) {}
    }
    this._swapTimer = setTimeout(() => {
      this.setData({ bouncing: false });
      this._busy = false;
    }, bounceMs);
  },
  openPromo(e) {
    // During a transition the tapped slide can differ from swiper.current.
    const index = e ? e.currentTarget.dataset.index : this.data.promoIndex;
    const slide = slides[index];
    if (slide && slide.foodId && findFood(slide.foodId)) toGoods(slide.foodId);
    else if (slide && slide.menuCat) toMenu(slide.menuCat);
  },
  onAdChange(e) {
    const index = e.detail.current;
    if (this.data.ad && this.data.ad.pairs[index] && index !== this.data.adIndex) {
      this.setData({ adIndex: index });
    }
  },
  openAd(e) {
    if (!this._visible || this._openingAd || !this.data.ad) return;
    const { pair, row } = e.currentTarget.dataset;
    const item = this.data.ad.pairs[pair].rows[row];
    const url = item.kind === "shop" ? "/pages/store/detail?id=" + encodeURIComponent(item.id) : goodsUrl(item.id);
    this._openingAd = true;
    wx.navigateTo({ url, fail: () => {
      this._openingAd = false;
      wx.showToast({ title: "商品打开失败，请重试", icon: "none" });
    } });
  },

  hideAd() {
    this.setData({ ad: null, adPlaying: false });
  },
  onResize() {
    this.setData(readChrome());
  },
  onShow() {
    this._visible = true;
    this._openingAd = false;
    if (this.data.ad) this.setData({ adPlaying: true });
    this.schedulePromo();
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 0 });
    }
    const a = getApp().globalData.address;
    const hour = new Date().getHours();
    const open = isOpen(hour);
    const coupons = claimedCount();
    const orders = wx.getStorageSync("h404_orders") || [];
    const recent = getRecentFoods();
    const room = a ? normalizeRoom(a.room) : "";
    const bound = !!(a && a.dorm && room && a.bed);
    const last = orders[0] || null;
    this.setData({
      dormText: bound ? a.dorm + " · " + room + "室 · " + a.bed : "未绑定宿舍床位 · 点此设置",
      nightHint: hour >= 21 || hour < 5,
      couponCount: coupons,
      hoursText: statusText(hour),
      shopOpen: open,
      annText: open ? taste.hook + " · " + taste.priceHook : "",
      lastOrder: last,
      recentFood: recent[0] || null,
      bound: bound,
      boundMark: bound ? "床" : "H",
      memberTitle: bound ? "床位已绑定，热食交到手" : "请绑定，享受更多床位福利",
      memberSub: bound ? a.dorm + " · 当面交" : "先写楼栋、寝室和床",
      bedShort: bound ? a.bed : "—",
      couponText: coupons ? coupons + " 张" : "—",
      orderShort: last ? "再来" : "—"
    });
  },
  goMenu() { toMenu(); },
  goStore() { wx.navigateTo({ url: "/pages/store/store" }); },
  goWed() { toMenu("wed"); },
  showChatOptions() {
    wx.showModal({
      title: "群聊暂未开放",
      content: "要查看寝室拼单吗？",
      confirmText: "去拼单",
      success: res => { if (res.confirm) this.goCombo(); }
    });
  },
  showRechargeOptions() {
    wx.showModal({
      title: "充值暂未开放",
      content: "要前往个人中心吗？",
      confirmText: "我的",
      success: res => { if (res.confirm) this.goProfile(); }
    });
  },
  goCombo() { toMenu("combo"); },
  goFood(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) { toMenu(); return; }
    toGoods(id);
  },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons" }); },
  goOrders() { wx.switchTab({ url: "/pages/orders/orders" }); },
  goVip() { wx.navigateTo({ url: "/pages/vip/vip" }); },
  goMember() { wx.navigateTo({ url: "/pages/member/member" }); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address" }); },
  goInbox() { wx.switchTab({url:"/pages/inbox/index"}); },
  goPackaging() { wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  goPlay() { wx.switchTab({ url: "/pages/play/play" }); },
  goProfile(e) {
    if (e && e.currentTarget.dataset.target === "vip") return this.goVip();
    wx.switchTab({ url: "/pages/profile/profile" });
  },
  onShareAppMessage() {
    return shareCard("home");
  },
  reorderLast() {
    startReorder(this.data.lastOrder);
  },
  reorderOrOrders() {
    if (this.data.lastOrder) this.reorderLast();
    else this.goOrders();
  }
});
