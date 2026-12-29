const { storeOnly, calcTotal, calcCount, cloneLines, qtyOf } = require("../../utils/cart");
const { packagingOptions } = require("../../data/menu");
const { getSelected } = require("../../data/coupons");
const taste = require("../../utils/taste");
const { isOpen, closedNotice } = require("../../utils/hours");
const { checkoutReady, confirmLines, payGate } = require("../../utils/checkoutReady");
const { usableAddress, localTest } = require("../../utils/bedAddress");
const { placeLine } = require("../../utils/place");
const { addressLine, contactLine, deliveryEtaText } = require("../../utils/checkoutInfo");
const { toMenu, toCart } = require("../../utils/nav");
const { plans, yuan, noodleIds } = require("../../data/vip-config");
const vip = require("../../utils/vip");
const { displayCart, sameCart, refreshQuote: requestQuote, applyQuote } = require("../../utils/cartReview");

Page({
  data: {
    cart: [], total: "0.00", payTotal: "", addressText: "", contactText: "", etaText: "等待确认", note: taste.delivery,
    packOpts: [], packExpanded: false, couponText: "选券", paying: false, shopOpen: true, closedBanner: "",
    readyKind: "ready", count: 0,
    plan: plans.hot_food, noodleQty: 0, buyPass: false, agreed: false, dismissed: false,
    loading: true, error: "", pending: false, quote: null, bill: {}
  },
  onLoad() {
    const stack = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const prev = stack[stack.length - 2];
    if (prev && prev.takeReview) {
      this._review = prev.takeReview();
      this._fromDrawer = !!this._review;
    }
  },
  onShow() {
    if (this._payLock || this._paid || this._attempt) return;
    const note = this._pendingNote || this.data.note || taste.delivery;
    this._pendingNote = "";
    const app = getApp();
    const raw = app.globalData.cart || [];
    const open = isOpen();
    const gate = checkoutReady({ count: calcCount(raw), hasAddress: usableAddress(app.globalData.address), open });
    if (gate.kind === "empty" || gate.kind === "needBed") {
      this._request = null;
      this.setData({
        readyKind: gate.kind, readyTitle: gate.title, readySub: gate.sub, readyCta: gate.cta,
        shopOpen: open, cart: [], note, quote: null
      });
      return;
    }
    const store = storeOnly(raw);
    const plan = store ? plans.convenience : plans.hot_food;
    const changed = this.data.plan.channel !== plan.channel;
    const cart = displayCart(raw);
    const review = this._review;
    this._review = null;
    const q = review && review.quote;
    const selected = getSelected();
    const matches = q && q.channel === plan.channel && sameCart(raw, review.cart);
    const buyPass = matches ? q.buyPass : !changed && this.data.buyPass;
    const a = app.globalData.address;
    const savedPacks = wx.getStorageSync("h404_pack_opts");
    const packOpts = store ? [] : packagingOptions.map(p => ({
      ...p, on: savedPacks && typeof savedPacks[p.id] === "boolean" ? savedPacks[p.id] : !!p.default
    }));
    const user = app.globalData.userInfo || wx.getStorageSync("h404_user") || {};
    const cups = noodleIds.reduce((sum, id) => sum + qtyOf(raw, id), 0);
    this.setData({
      cart, plan, cups, storeOnly: store, noodleQty: Math.min(this.data.noodleQty, cups),
      buyPass, agreed: buyPass && this.data.agreed,
      dismissed: changed ? false : this.data.dismissed,
      total: calcTotal(raw).toFixed(2), addressText: addressLine(a),
      contactText: contactLine(a, user), etaText: deliveryEtaText(q),
      packOpts, note, couponText: selected ? selected.title : "选券", shopOpen: open,
      closedBanner: open ? "" : closedNotice().content, readyKind: "ready", count: calcCount(raw)
    });
    if (!localTest && matches && q.couponId === (selected && selected.id) && Date.parse(q.expiresAt) > Date.now()) {
      applyQuote(this, q);
      this.setData({ etaText: deliveryEtaText(q) });
      return;
    }
    if (changed) this.setData({ quote: null });
    return this.refreshQuote();
  },
  async refreshQuote() {
    const seq = this._etaSeq = (this._etaSeq || 0) + 1;
    await requestQuote.call(this);
    if (seq !== this._etaSeq || this.data.readyKind !== "ready") return;
    this.setData({ etaText: deliveryEtaText(this.data.quote) });
  },
  onUnload() { this._request = null; this._etaSeq = -1; },
  retryQuote() {
    if (!this.data.loading && this.data.error) return this.refreshQuote();
  },
  togglePass() {
    if (this._payLock || this._attempt || !this.data.quote || this.data.quote.memberActive) return;
    this.setData({ buyPass: !this.data.buyPass, agreed: false, dismissed: false });
    return this.refreshQuote();
  },
  dismiss() {
    if (this._payLock || this._attempt) return;
    this.setData({ dismissed: !this.data.dismissed, agreed: false, buyPass: false });
    return this.refreshQuote();
  },
  changeNoodles(e) {
    if (this._payLock || this._attempt) return;
    const qty = Math.max(0, Math.min(this.data.cups, this.data.noodleQty + Number(e.currentTarget.dataset.delta)));
    if (qty === this.data.noodleQty) return;
    this.setData({ noodleQty: qty });
    return this.refreshQuote();
  },
  openVip() {
    wx.navigateTo({ url: "/pages/vip/vip?channel=" + this.data.plan.channel });
  },
  openAgreement() { vip.agreement(this.data.plan); },
  openPrivacy() { wx.navigateTo({ url: "/pages/privacy/privacy" }); },
  consent() {
    if (!this._payLock && !this._attempt) this.setData({ agreed: !this.data.agreed });
  },
  togglePackaging() {
    this.setData({ packExpanded: !this.data.packExpanded });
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
  goCart() {
    if (this._fromDrawer) return wx.navigateBack();
    toCart();
  },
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
    if (this._payLock || this._paid) return;
    if (this._attempt) {
      this._payLock = true;
      return this.doPay();
    }
    const { loading, error, quote, agreed, count, payTotal, cart } = this.data;
    if (error) return this.retryQuote();
    if (loading || !quote) return;
    if (!quote.eligible) return wx.showToast({ title: "未达起送金额，请加购商品或选择月卡", icon: "none" });
    if (quote.buyPass && !agreed) {
      if (wx.pageScrollTo) wx.pageScrollTo({ selector: "#agreement", duration: 240 });
      return wx.showToast({ title: "请先阅读并同意协议", icon: "none" });
    }
    const app = getApp();
    const notice = closedNotice();
    const gate = payGate({ open: notice.open, count, locked: false });
    if (!gate.ok) return wx.showModal({ title: notice.title, content: notice.content, showCancel: false });
    const raw = app.globalData.cart;
    const coupon = getSelected();
    if (!usableAddress(app.globalData.address) || (localTest && this._request?.addressId !== app.globalData.address.addressId) || !sameCart(raw, cart) || quote.couponId !== (coupon && coupon.id) ||
        Date.parse(quote.expiresAt) <= Date.now()) {
      wx.showToast({ title: "请重新确认报价", icon: "none" });
      return this.onShow();
    }
    this._payLock = true;
    this.setData({ paying: true });
    this._snapshot = { lines: cloneLines(raw), address: app.globalData.address, quote, coupon };
    const lines = confirmLines({ place: placeLine(app.globalData.address), count, payText: payTotal });
    if (quote.buyPass) lines.splice(1, 0, "含" + this.data.plan.name + " ¥" + this.data.bill.pass);
    wx.showModal({
      title: "确认交到这张床", content: lines.join("\n"), confirmText: "提交",
      success: res => res.confirm ? this.doPay() : this.unlock(),
      fail: () => this.unlock()
    });
  },
  unlock() {
    this._payLock = false;
    this.setData({ paying: false, pending: !!this._attempt });
  },
  async doPay() {
    if (this._paid) return;
    if (!this._payLock || !this._snapshot || this._submitting) return;
    this._submitting = true;
    this.setData({ paying: true });
    const { lines, address, quote, coupon } = this._snapshot;
    try {
      if (!this._attempt && !isOpen()) throw new Error("已打烊，无法提交订单");
      const packs = this.data.packOpts.filter(p => p.on).map(p => p.label);
      const packText = packs.length ? "分装：" + packs.join("、") : "";
      const remark = [packText, (this.data.note || "").trim()].filter(Boolean).join("；").slice(0, 120);
      const result = await vip.pay(this, {
        quoteId: quote.quoteId, agreed: this.data.agreed, remark
      }, quote.totalFen);
      if (result.status !== "succeeded") {
        wx.showToast({ title: vip.outcome(result.status), icon: "none" });
        return;
      }
      this._paid = true;
      const order = {
        id: result.orderId, paymentId: result.paymentId, items: lines, address,
        note: this.data.note, packs: this.data.packOpts.filter(p => p.on).map(p => p.label),
        coupon: coupon ? coupon.title : "", couponOff: quote.discountFen / 100,
        total: yuan(quote.goodsTotalFen), paidTotal: yuan(quote.totalFen), bill: vip.bill(quote),
        passName: quote.buyPass ? this.data.plan.name : "", noodleQty: quote.noodleQty,
        status: "paid", statusText: "已支付", createdAt: Date.now(), displayOrderNo: result.displayOrderNo ?? null, businessDate: result.businessDate || "", orderNo: result.orderNo || ""
      };
      const orders = wx.getStorageSync("h404_orders") || [];
      wx.setStorageSync("h404_orders", [order, ...orders.filter(o => o.id !== order.id)]);
      const app = getApp();
      if (JSON.stringify(app.globalData.cart) === JSON.stringify(lines)) app.saveCart([]);
      wx.redirectTo({ url: "/pages/order-detail/order-detail?id=" + order.id });
    } catch (err) {
      wx.showToast({ title: err.message, icon: "none" });
    } finally {
      this._submitting = false;
      this.unlock();
      if (!this._paid && !this._attempt) await this.onShow();
    }
  }
});
