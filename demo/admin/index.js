const api = require("../utils/api");
const {
  stateInfo,
  TICKET_KIND_LABEL,
  PAYMENT_STATE_LABEL,
  fenToYuan,
  shortId,
  fmtClock,
  formatAddress,
  copyText
} = require("../utils/format");

const ACTIVE_STATES = ["pending", "accepted", "ready", "delivering"];

Page({
  data: {
    token: "admin",
    tab: "orders",
    orderFilter: "all",
    orders: [],
    viewOrders: [],
    pendingParts: [],
    stores: [],
    products: [],
    auditList: [],
    kpi: { pending: 0, unassigned: 0, openTickets: 0, refundPending: 0 },
    replyDrafts: {},
    runnerDrafts: {},
    newStoreName: "",
    staffNames: {},
    lastCreatedStaff: null,
    prodForm: {
      id: "",
      name: "",
      storeIndex: 0,
      priceFen: "",
      priceYuanPreview: "0.00",
      main: true
    },
    error: "",
    lastSync: ""
  },
  onShow() {
    this.refreshAll();
    this.startPoll();
  },
  onHide() { this.stopPoll(); },
  onUnload() { this.stopPoll(); },
  onPullDownRefresh() {
    this.refreshAll().finally(() => wx.stopPullDownRefresh());
  },
  startPoll() {
    this.stopPoll();
    this._timer = setInterval(() => this.tickEvents(), 3000);
  },
  stopPoll() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  },
  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    this.setData({ tab });
    if (tab === "audit") this.fetchAudit();
  },
  setOrderFilter(e) {
    const orderFilter = e.currentTarget.dataset.f;
    this.setData({ orderFilter });
    this.applyOrderFilter(orderFilter, this.data.orders);
  },
  applyOrderFilter(f, orders) {
    let list = orders;
    if (f === "unassigned") {
      list = orders.filter((o) => o.canAssign);
    } else if (f === "active") {
      list = orders.filter((o) => ACTIVE_STATES.includes(o.state));
    } else if (f === "tickets") {
      list = orders.filter((o) => o.tickets && o.tickets.length > 0);
    } else if (f === "ended") {
      list = orders.filter((o) => ["refund_pending", "refunded", "delivered"].includes(o.state));
    }
    this.setData({ viewOrders: list });
  },
  decorateOrder(o) {
    const info = stateInfo(o.state);
    const parts = (o.parts || []).map((p) => {
      const pi = stateInfo(p.state);
      return {
        ...p,
        shortId: shortId(p.id),
        amountYuan: fenToYuan(p.amount),
        stateLabel: p.picked && p.state === "ready" ? "已出餐 · 骑手已取" : pi.label,
        stateTone: pi.tone
      };
    });
    const tickets = (o.tickets || []).map((t) => ({
      ...t,
      shortId: shortId(t.id),
      kindLabel: TICKET_KIND_LABEL[t.kind] || t.kind,
      isOpen: t.state === "open"
    }));
    const paymentState = (o.payment && o.payment.state) || "unpaid";
    return {
      ...o,
      shortId: shortId(o.id),
      stateLabel: info.label,
      stateTone: info.tone,
      amountYuan: fenToYuan(o.payment && o.payment.amount),
      paymentLabel: PAYMENT_STATE_LABEL[paymentState] || paymentState,
      addressText: formatAddress(o.address),
      phone: (o.address && o.address.phone) || "",
      canAssign: ACTIVE_STATES.includes(o.state) && !o.runner,
      parts,
      tickets
    };
  },
  refreshAll() {
    const token = this.data.token;
    return Promise.all([
      api.request({ method: "GET", path: "/orders", token }),
      api.request({ method: "GET", path: "/pending", token }),
      api.request({ method: "GET", path: "/catalog", token })
    ]).then(([rawOrders, rawPending, catalog]) => {
      const orders = (Array.isArray(rawOrders) ? rawOrders : []).slice().reverse().map((o) => this.decorateOrder(o));
      const pendingParts = (Array.isArray(rawPending) ? rawPending : []).map((p) => ({
        ...p,
        shortId: shortId(p.id),
        amountYuan: fenToYuan(p.amount)
      }));
      const stores = (catalog && catalog.stores) || [];
      const products = (catalog && catalog.products) || [];
      const storeMap = {};
      stores.forEach((s) => { storeMap[s.id] = s.name; });
      const enrichedProducts = products.map((p) => ({
        ...p,
        storeName: storeMap[p.store] || p.store,
        priceYuan: fenToYuan(p.price)
      }));
      const kpi = {
        pending: pendingParts.length,
        unassigned: orders.filter((o) => o.canAssign).length,
        openTickets: orders.reduce((n, o) => n + o.tickets.filter((t) => t.isOpen).length, 0),
        refundPending: orders.filter((o) => o.state === "refund_pending").length
      };
      const now = new Date();
      const pad = (n) => (n < 10 ? "0" + n : String(n));
      this.setData({
        orders,
        pendingParts,
        stores,
        products: enrichedProducts,
        kpi,
        error: "",
        lastSync: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      });
      this.applyOrderFilter(this.data.orderFilter, orders);
      if (this.data.tab === "audit") this.fetchAudit();
    }).catch((err) => {
      this.setData({ error: api.errorMessage(err) });
    });
  },
  tickEvents() {
    api.pollEvents(this.data.token).then((events) => {
      if (events.length || this.data.error) this.refreshAll();
    }).catch(() => {});
  },
  fetchAudit() {
    api.request({ method: "GET", path: "/audit", token: this.data.token }).then((rows) => {
      const list = (Array.isArray(rows) ? rows : []).slice().reverse().map((row, idx) => ({
        key: `${row.time}-${idx}`,
        actor: row.actor,
        type: row.type,
        targetText: typeof row.target === "string" ? row.target : JSON.stringify(row.target),
        timeText: fmtClock(row.time)
      }));
      this.setData({ auditList: list });
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
    });
  },
  onRunnerInput(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ [`runnerDrafts.${id}`]: e.detail.value });
  },
  assignRunner(e) {
    const id = e.currentTarget.dataset.id;
    const runner = String(e.currentTarget.dataset.runner || this.data.runnerDrafts[id] || "").trim();
    if (!runner) {
      wx.showToast({ title: "请输入骑手 ID", icon: "none" });
      return;
    }
    api.request({
      method: "POST",
      path: `/orders/${id}/assign`,
      data: { runner },
      token: this.data.token
    }).then(() => {
      wx.showToast({ title: `已指派 ${runner}`, icon: "success" });
      return this.refreshAll();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
    });
  },
  onReplyInput(e) {
    const tid = e.currentTarget.dataset.tid;
    this.setData({ [`replyDrafts.${tid}`]: e.detail.value });
  },
  sendReply(e) {
    const oid = e.currentTarget.dataset.oid;
    const tid = e.currentTarget.dataset.tid;
    const reply = String(this.data.replyDrafts[tid] || "").trim();
    if (!reply) {
      wx.showToast({ title: "请填写售后回复", icon: "none" });
      return;
    }
    api.request({
      method: "POST",
      path: `/orders/${oid}/reply`,
      data: { ticket: tid, reply },
      token: this.data.token
    }).then(() => {
      this.setData({ [`replyDrafts.${tid}`]: "" });
      wx.showToast({ title: "已回复工单", icon: "success" });
      return this.refreshAll();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
    });
  },
  onNewStoreInput(e) {
    this.setData({ newStoreName: e.detail.value });
  },
  createStore() {
    const name = String(this.data.newStoreName || "").trim();
    if (!name) {
      wx.showToast({ title: "请输入门店名称", icon: "none" });
      return;
    }
    api.request({
      method: "POST",
      path: "/stores",
      data: { name },
      token: this.data.token
    }).then((store) => {
      this.setData({ newStoreName: "" });
      wx.showToast({ title: `已创建 ${store.name}`, icon: "success" });
      return this.refreshAll();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
    });
  },
  toggleStoreOpen(e) {
    const id = e.currentTarget.dataset.id;
    const open = !!e.detail.value;
    api.request({
      method: "POST",
      path: `/stores/${id}`,
      data: { open },
      token: this.data.token
    }).then(() => {
      wx.showToast({ title: open ? "已恢复营业" : "已设为打烊", icon: "none" });
      return this.refreshAll();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
      this.refreshAll();
    });
  },
  onStaffNameInput(e) {
    const storeId = e.currentTarget.dataset.store;
    this.setData({ [`staffNames.${storeId}`]: e.detail.value });
  },
  bindStaff(e) {
    const storeId = e.currentTarget.dataset.store;
    const storeName = e.currentTarget.dataset.name || storeId;
    const name = String(this.data.staffNames[storeId] || "").trim();
    if (!name) {
      wx.showToast({ title: "请输入员工姓名", icon: "none" });
      return;
    }
    api.request({
      method: "POST",
      path: `/stores/${storeId}/staff`,
      data: { name },
      token: this.data.token
    }).then((staff) => {
      api.saveStaffRecord({ ...staff, storeName });
      this.setData({
        [`staffNames.${storeId}`]: "",
        lastCreatedStaff: { ...staff, storeName }
      });
      wx.showToast({ title: "员工 Token 已生成", icon: "success" });
      return this.refreshAll();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
    });
  },
  openMerchantWithStaff() {
    const s = this.data.lastCreatedStaff;
    if (!s || !s.token) return;
    wx.navigateTo({ url: `/demo/merchant/index?token=${encodeURIComponent(s.token)}` });
  },
  copyTextTap(e) {
    copyText(e.currentTarget.dataset.text, e.currentTarget.dataset.label || "");
  },
  onProdId(e) { this.setData({ "prodForm.id": e.detail.value }); },
  onProdName(e) { this.setData({ "prodForm.name": e.detail.value }); },
  onProdStore(e) { this.setData({ "prodForm.storeIndex": Number(e.detail.value) || 0 }); },
  onProdPrice(e) {
    const raw = String(e.detail.value || "").replace(/[^\d]/g, "");
    this.setData({
      "prodForm.priceFen": raw,
      "prodForm.priceYuanPreview": fenToYuan(raw || 0)
    });
  },
  onProdMain(e) { this.setData({ "prodForm.main": !!e.detail.value }); },
  fillProductForm(e) {
    const prod = e.currentTarget.dataset.prod;
    if (!prod) return;
    const idx = Math.max(0, this.data.stores.findIndex((s) => s.id === prod.store));
    this.setData({
      prodForm: {
        id: prod.id,
        name: prod.name,
        storeIndex: idx,
        priceFen: String(prod.price),
        priceYuanPreview: fenToYuan(prod.price),
        main: !!prod.main
      }
    });
    wx.showToast({ title: "已填入表单，修改后点保存", icon: "none" });
  },
  saveProduct() {
    const { prodForm, stores } = this.data;
    const store = stores[prodForm.storeIndex];
    const id = String(prodForm.id || "").trim();
    const name = String(prodForm.name || "").trim();
    const price = Number(prodForm.priceFen);
    if (!store) {
      wx.showToast({ title: "请先创建并选择门店", icon: "none" });
      return;
    }
    if (!id || !name || !Number.isInteger(price) || price < 1 || price > 1000000) {
      wx.showToast({ title: "请填写有效 ID、名称及价格（1~1000000 分）", icon: "none" });
      return;
    }
    api.request({
      method: "POST",
      path: "/products",
      data: { id, name, store: store.id, price, main: !!prodForm.main },
      token: this.data.token
    }).then(() => {
      wx.showToast({ title: "商品已保存", icon: "success" });
      this.setData({
        prodForm: { id: "", name: "", storeIndex: prodForm.storeIndex, priceFen: "", priceYuanPreview: "0.00", main: true }
      });
      return this.refreshAll();
    }).catch((err) => {
      wx.showToast({ title: api.errorMessage(err), icon: "none" });
    });
  },
  goFinance() {
    wx.navigateTo({ url: "/demo/finance/index" });
  },
  goHub() {
    wx.navigateTo({ url: "/demo/hub/index" });
  }
});
