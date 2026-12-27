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
  lifetimes: {
    detached() { this._clearPrompt = null; }
  },
  observers: {
    open(value) { if (!value) this._clearPrompt = null; },
    cartlines(value) {
      if (Array.isArray(value)) this.setData({ lines: value });
    }
  },
  methods: {
    setLines(lines) {
      this.setData({ lines: Array.isArray(lines) ? lines : [] });
    },
    noop() {},
    onClose() { this._clearPrompt = null; this.triggerEvent("close"); },
    onClear() {
      if (!this.data.open || !this.data.count || this._clearPrompt) return;
      const prompt = this._clearPrompt = {};
      const finish = confirmed => {
        if (prompt !== this._clearPrompt) return;
        this._clearPrompt = null;
        if (confirmed && this.data.open) this.triggerEvent("clear");
      };
      wx.showModal({
        title: "清空购物车？",
        content: "将移除" + this.data.plan.business + "购物车中的所有商品",
        confirmText: "清空", confirmColor: "#e10613",
        success: res => finish(res.confirm),
        fail: () => finish(false)
      });
    },
    togglePass() {
      if (this.data.open && !this._clearPrompt && !this.data.loading) this.triggerEvent("pass");
    },
    onConfirm() {
      if (this.data.open && !this._clearPrompt && !this.data.loading) this.triggerEvent("confirm");
    },
    onChange(e) {
      if (!this.data.open || this._clearPrompt) return;
      const { key, delta } = e.currentTarget.dataset;
      this.triggerEvent("change", { key, delta: Number(delta) });
    }
  }
});
