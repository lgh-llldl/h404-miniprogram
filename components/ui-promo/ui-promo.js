Component({
  properties: {
    items: { type: Array, value: [] },
    cardId: { type: String, value: "" },
    tag: { type: String, value: "" },
    title: { type: String, value: "" },
    sub: { type: String, value: "" },
    tone: { type: String, value: "promo" },
    decor: { type: String, value: "stripe" },
    compact: { type: Boolean, value: false }
  },
  methods: {
    onPick(e) {
      const id = e.currentTarget.dataset.id || this.properties.cardId || "";
      this.triggerEvent("pick", { id: id });
    }
  }
});
