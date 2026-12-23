const { storeOnly, calcTotal, calcCount, cloneLines } = require("../../utils/cart");
const { maskPhone } = require("../../utils/format");
const { packagingOptions } = require("../../data/menu");
const { getSelected, couponLabel } = require("../../data/coupons");
const taste = require("../../utils/taste");
const { isOpen, closedNotice } = require("../../utils/hours");
const { checkoutReady, confirmLines, payGate, settleBill } = require("../../utils/checkoutReady");
const { placeLine, normalizePhone } = require("../../utils/place");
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
  quote(raw) {
    const selected = getSelected();
    const bill = settleBill(calcTotal(raw || []), selected ? Number(selected.off || 0) : 0);
    return { selected: selected, bill: bill, count: calcCount(raw || []) };
  },
  onShow() {
    const note = this._pendingNote || this.data.note || taste.delivery;
    this._pendingNote = "";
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
        cart: [],
        note: note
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
    const packOpts = storeOnly(raw) ? [] : packagingOptions.map((p) => ({
      ...p,
      on: savedPacks && typeof savedPacks[p.id] === "boolean" ? savedPacks[p.id] : !!p.default
    }));
    const quoted = this.quote(raw);
    const phone = normalizePhone(a.phone);
    this.setData({
      cart,
      storeOnly: storeOnly(cart),
      total: quoted.bill.subtotal,
      payTotal: quoted.bill.pay,
      addressText: placeLine(a) + (phone ? " · " + maskPhone(phone) : ""),
      packOpts,
      note: note,
      couponText: couponLabel(quoted.selected),
      couponOff: quoted.bill.couponOff,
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
    const quoted = this.quote(getApp().globalData.cart || []);
    this.setData({
      couponText: couponLabel(quoted.selected),
      couponOff: quoted.bill.couponOff,
      payTotal: quoted.bill.pay,
      total: quoted.bill.subtotal,
      count: quoted.count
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
  goPackaging(){ if (this.data.storeOnly) return; wx.navigateTo({ url: "/pages/packaging/packaging" }); },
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
    const raw = getApp().globalData.cart || [];
    const gate = payGate({
      locked: !!(this._payLock || this._paid),
      open: notice.open,
      count: calcCount(raw)
    });
    if (!gate.ok) {
      if (gate.reason === "closed") {
        this.setData({ shopOpen: false, closedBanner: notice.content });
        wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
      }
      return;
    }
    this._payLock = true;
    const quoted = this.quote(raw);
    this.setData({
      total: quoted.bill.subtotal,
      payTotal: quoted.bill.pay,
      couponOff: quoted.bill.couponOff,
      couponText: couponLabel(quoted.selected),
      count: quoted.count
    });
    const a = getApp().globalData.address || {};
    const that = this;
    wx.showModal({
      title: "确认交到这张床",
      content: confirmLines({ place: placeLine(a), count: quoted.count, payText: quoted.bill.pay }).join("\n"),
      confirmText: "提交",
      success(res) {
        if (res.confirm) that.doPay();
        else that._payLock = false;
      },
      fail() {
        that._payLock = false;
      }
    });
  },
  doPay() {
    if (this._paid) return;
    const app = getApp();
    const raw = app.globalData.cart || [];
    const gate = payGate({ locked: false, open: isOpen(), count: calcCount(raw) });
    if (!gate.ok) {
      this._payLock = false;
      this.setData({ paying: false });
      return;
    }
    this._paid = true;
    this.setData({ paying: true });
    const quoted = this.quote(raw);
    const packs = this.data.packOpts.filter((p) => p.on).map((p) => p.label);
    const order = {
      id: "H" + Date.now(),
      items: cloneLines(raw),
      address: app.globalData.address,
      note: this.data.note || taste.delivery,
      packs,
      coupon: quoted.selected ? quoted.selected.title : "",
      couponOff: quoted.bill.couponOff,
      total: quoted.bill.pay,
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
