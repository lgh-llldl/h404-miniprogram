Component({
  properties: {
    open: { type: Boolean, value: false },
    cartlines: { type: Array, value: [] },
    count: { type: Number, value: 0 },
    plan: { type: Object, value: {} },
    quote: { type: Object, value: null },
    bill: { type: Object, value: {} },
    buyPass: { type: Boolean, value: false },
    loading: { type: Boolean, value: false },
    error: { type: String, value: "" }
  },
  data: { lines: [] },
  observers: {
    cartlines(value) {
      if (Array.isArray(value)) this.setData({ lines: value });
    }
  },
  methods: {
    setLines(lines) {
      this.setData({ lines: Array.isArray(lines) ? lines : [] });
    },
    noop() {},
    onClose() { this.triggerEvent("close"); },
    onClear() {
      wx.showModal({
        title: "清空购物车？",
        content: "将移除" + this.data.plan.business + "购物车中的所有商品",
        confirmText: "清空", confirmColor: "#e10613",
        success: res => { if (res.confirm) this.triggerEvent("clear"); }
      });
    },
    togglePass() { this.triggerEvent("pass"); },
    onConfirm() { this.triggerEvent("confirm"); },
    onChange(e) {
      const { key, delta } = e.currentTarget.dataset;
      this.triggerEvent("change", { key, delta: Number(delta) });
    }
  }
});
