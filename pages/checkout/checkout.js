const { maskPhone } = require("../../utils/format");
const { packagingOptions } = require("../../data/menu");
const { getSelected } = require("../../data/coupons");
const { quote } = require("../../utils/quote");
const taste = require("../../utils/taste");
const { isOpen, statusText } = require("../../utils/hours");

Page({
  data: {
    cart: [],
    total: "0.00",
    payTotal: "0.00",
    addressText: "",
    note: taste.delivery,
    packOpts: [],
    couponText: "暂未选券",
    couponOff: 0,
    count: 0,
    giftText: "",
    paying: false,
    shopOpen: true,
    tasteLine: taste.line,
    etaText: "出餐后约 15–25 分钟（楼栋内）"
  },
  _quote() {
    const app = getApp();
    return quote({
      items: (app.globalData && app.globalData.cart) || [],
      coupon: getSelected(),
      weekday: new Date().getDay()
    });
  },
  onShow() {
    const app = getApp();
    const raw = app.globalData.cart || [];
    if (!raw.length) {
      wx.showToast({ title: "购物车为空", icon: "none" });
      setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/index/index" }) }), 400);
      return;
    }
    const cart = raw.map((i) => ({
      ...i,
      cartKey: i.cartKey || i.id,
      packsText: (i.packs || []).join(" · "),
      line: (Number(i.price) * Number(i.num)).toFixed(2)
    }));
    const a = app.globalData.address;
    if (!a) {
      wx.redirectTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    const savedPacks = wx.getStorageSync("h404_pack_opts");
    const packOpts = packagingOptions.map((p) => ({
      ...p,
      on: savedPacks && typeof savedPacks[p.id] === "boolean" ? savedPacks[p.id] : !!p.default
    }));
    const q = this._quote();
    const selected = getSelected();
    this.setData({
      cart,
      count: q.count,
      total: q.subtotalText,
      payTotal: q.payText,
      addressText: a.dorm + " " + a.room + "室 " + a.bed + (a.phone ? " · " + maskPhone(a.phone) : ""),
      packOpts,
      note: this.data.note || taste.delivery,
      couponText: selected ? selected.title + " · " + q.couponReason : "暂未选券",
      couponOff: q.couponOk ? q.off : 0,
      giftText: q.gift,
      paying: false,
      shopOpen: isOpen(),
      tasteLine: taste.line,
      etaText: "出餐后约 15–25 分钟 · " + a.dorm + " 当面交"
    });
  },
  syncCoupon() {
    const q = this._quote();
    const selected = getSelected();
    this.setData({
      count: q.count,
      total: q.subtotalText,
      payTotal: q.payText,
      couponText: selected ? selected.title + " · " + q.couponReason : "暂未选券",
      couponOff: q.couponOk ? q.off : 0,
      giftText: q.gift
    });
  },
  editAddress() {
    wx.navigateTo({ url: "/pages/address/address" });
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
    const map = {};
    packOpts.forEach((p) => { map[p.id] = p.on; });
    wx.setStorageSync("h404_pack_opts", map);
    this.setData({ packOpts });
  },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons?from=checkout" }); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  goRemark() {
    wx.navigateTo({
      url: "/pages/remark/remark?note=" + encodeURIComponent(this.data.note || taste.delivery)
    });
  },
  pay() {
    if (this.data.paying) return;
    if (!isOpen()) {
      wx.showModal({ title: "当前已打烊", content: statusText(), showCancel: false });
      return;
    }
    const q = this._quote();
    const a = getApp().globalData.address || {};
    const place = [a.dorm, (a.room || "") + "室", a.bed].filter(Boolean).join(" ");
    const that = this;
    wx.showModal({
      title: "确认交到这张床",
      content: [place, q.count + " 件 · 应付 ¥" + q.payText, q.couponReason, "模拟支付，不会扣真钱"].join("\n"),
      confirmText: "提交",
      success(res) {
        if (res.confirm) that.doPay();
      }
    });
  },
  doPay() {
    if (this.data.paying) return;
    if (!isOpen()) {
      wx.showModal({ title: "当前已打烊", content: statusText(), showCancel: false });
      return;
    }
    this.setData({ paying: true });
    const app = getApp();
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const selected = getSelected();
    const q = this._quote();
    let note = this.data.note || taste.delivery;
    if (q.gift && note.indexOf(q.gift) < 0) note = note + " · " + q.gift;
    const order = {
      id: "H" + Date.now(),
      items: app.globalData.cart.slice(),
      address: app.globalData.address,
      note,
      packs,
      coupon: selected && q.couponOk ? selected.title : "",
      couponOff: q.couponOk ? q.off : 0,
      total: q.payText,
      status: "paid",
      statusText: "已支付",
      createdAt: Date.now(),
      cred: "D" + String(Date.now()).slice(-6)
    };
    const orders = wx.getStorageSync("h404_orders") || [];
    orders.unshift(order);
    wx.setStorageSync("h404_orders", orders);
    app.saveCart([]);
    wx.redirectTo({ url: "/pages/order-detail/order-detail?id=" + order.id });
  }
});
