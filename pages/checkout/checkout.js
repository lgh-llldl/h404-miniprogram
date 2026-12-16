const { calcTotal, calcCount } = require("../../utils/cart");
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
    const packOpts = packagingOptions.map((p) => ({
      ...p,
      on: savedPacks && typeof savedPacks[p.id] === "boolean" ? savedPacks[p.id] : !!p.default
    }));
    const quoted = this.quote(raw);
    const phone = normalizePhone(a.phone);
    this.setData({
      cart,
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
    this._paid = true; this.setData({ paying: true });
    const a = app.globalData.address || {}, items = raw.map((i) => ({ id: i.id, price: Math.round(Number(i.price) * 100), qty: Number(i.num) || 1 }));
    const q = this.quote(raw), amount = Math.round(q.bill.pay * 100), area = (a.dorm === "3号楼" || a.dorm === "4号楼") ? "西区" : "东区", dorm = String(a.dorm || "1号楼") + (a.room ? " " + a.room + "室" : "");
    let base = "http://127.0.0.1:4040", token = "customer";
    try { base = (wx.getStorageSync("h404_api_base") || "").replace(/\/+$/, "") || base; token = wx.getStorageSync("h404_customer_token") || token; } catch (e) {}
    const hdr = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const fail = () => {
      this._paid = this._payLock = false;
      this.setData({ paying: false });
      wx.showModal({title:"请求未确认",content:"请先到订单页核对状态，避免重复下单",showCancel:false});
    };
    wx.request({
      url: base + "/orders", method: "POST", header: hdr, data: { items, amount, coupon: q.selected ? q.selected.id : "", note: this.data.note.trim(), packs: this.data.packOpts.filter(p => p.on).map(p => p.label), address: { area, dorm, bed: a.bed || "上铺A", phone: normalizePhone(a.phone) } },
      success: (res) => {
        if (res.statusCode !== 200 || !res.data || !res.data.id) {
          this._paid = false; this._payLock = false; this.setData({ paying: false });
          return wx.showModal({ title: "下单失败", content: "门店已打烊或参数异常（" + res.statusCode + "）", showCancel: false });
        }
        const o = res.data;
        wx.request({ url: base + "/orders/" + o.id + "/notify", method: "POST", header: hdr, data: o.payment,
          fail, success: r => { if (r.statusCode !== 200 || r.data.payment.state !== "paid") return fail(); app.saveCart([]); wx.redirectTo({ url: "/pages/order-detail/order-detail?id=" + o.id + "&token=" + token }); } });
      },
      fail
    });
  }
});
