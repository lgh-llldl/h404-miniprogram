const { calcTotal, calcCount } = require("../../utils/cart");
const { maskPhone } = require("../../utils/format");
const { packagingOptions } = require("../../data/menu");
const { getSelected, couponLabel } = require("../../data/coupons");
const taste = require("../../utils/taste");
const { isOpen, closedNotice } = require("../../utils/hours");
const { checkoutReady, confirmLines } = require("../../utils/checkoutReady");
const { toMenu, toCart } = require("../../utils/nav");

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
    paying: false,
    shopOpen: true,
    closedBanner: "",
    readyKind: "ready",
    readyTitle: "",
    readySub: "",
    readyCta: "",
    count: 0,
    tasteLine: taste.line,
    etaText: "出餐后约 15–25 分钟（楼栋内）"
  },
  onShow() {
    const app = getApp();
    const raw = app.globalData.cart || [];
    const open = isOpen();
    const gate = checkoutReady({ count: calcCount(raw), hasAddress: !!app.globalData.address, open: open });
    if (gate.kind !== "ready") {
      this.setData({
        readyKind: gate.kind,
        readyTitle: gate.title,
        readySub: gate.sub,
        readyCta: gate.cta,
        shopOpen: open,
        cart: []
      });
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
    const sub = calcTotal(raw);
    const selected = getSelected();
    const off = selected ? Number(selected.off || 0) : 0;
    const pay = Math.max(0, sub - off);
    this.setData({
      cart,
      total: sub.toFixed(2),
      payTotal: pay.toFixed(2),
      addressText: a.dorm + " " + a.room + "室 " + a.bed + (a.phone ? " · " + maskPhone(a.phone) : ""),
      packOpts,
      note: this.data.note || taste.delivery,
      couponText: couponLabel(selected),
      couponOff: off,
      paying: false,
      shopOpen: open,
      closedBanner: open ? "" : closedNotice().content,
      readyKind: "ready",
      count: calcCount(raw),
      tasteLine: taste.line,
      etaText: "出餐后约 15–25 分钟 · " + a.dorm + " 当面交"
    });
  },
  syncCoupon() {
    const selected = getSelected();
    const off = selected ? Number(selected.off || 0) : 0;
    const sub = Number(this.data.total || 0);
    this.setData({
      couponText: couponLabel(selected),
      couponOff: off,
      payTotal: Math.max(0, sub - off).toFixed(2)
    });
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
  goCart() { toCart(); },
  goAddress() { wx.navigateTo({ url: "/pages/address/address?next=checkout" }); },
  goReady() {
    if (this.data.readyKind === "needBed") {
      wx.navigateTo({ url: "/pages/address/address?next=checkout" });
      return;
    }
    toMenu();
  },
  goCoupons() { wx.navigateTo({ url: "/pages/coupons/coupons?from=checkout" }); },
  onNote(e) { this.setData({ note: e.detail.value }); },
  goRemark() {
    wx.navigateTo({
      url: "/pages/remark/remark?note=" + encodeURIComponent(this.data.note || taste.delivery)
    });
  },
  pay() {
    const notice = closedNotice();
    if (!notice.open) {
      this.setData({ shopOpen: false, closedBanner: notice.content });
      wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
      return;
    }
    const a = getApp().globalData.address || {};
    const place = [a.dorm, (a.room || "") + "室", a.bed].filter(Boolean).join(" ");
    const that = this;
    wx.showModal({
      title: "确认交到这张床",
      content: confirmLines({ place: place, count: this.data.count, payText: this.data.payTotal }).join("\n"),
      confirmText: "提交",
      success(res) {
        if (res.confirm) that.doPay();
      }
    });
  },
  doPay() {
    if (this.data.paying) return;
    if (!isOpen()) return;
    this.setData({ paying: true });
    const app = getApp();
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const selected = getSelected();
    const order = {
      id: "H" + Date.now(),
      items: app.globalData.cart.slice(),
      address: app.globalData.address,
      note: this.data.note || taste.delivery,
      packs,
      coupon: selected ? selected.title : "",
      couponOff: this.data.couponOff,
      total: this.data.payTotal,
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
