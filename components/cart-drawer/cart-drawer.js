Component({
  properties: {
    open: { type: Boolean, value: false },
    items: { type: Array, value: [] },
    count: { type: Number, value: 0 },
    tip: { type: String, value: "当面交 · 不进柜" }
  },
  data: { storeItems: null },
  methods: {
    setStoreItems(items) { this.setData({ storeItems: items }); },
    noop() {},
    onClose() { this.triggerEvent("close"); },
    onClear() { this.triggerEvent("clear"); },
    onBag() { this.triggerEvent("bag"); },
    onChange(e) {
      const { key, delta } = e.currentTarget.dataset;
      this.triggerEvent("change", { key, delta: Number(delta) });
    }
  }
});
