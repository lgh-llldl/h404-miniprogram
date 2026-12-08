Component({
  properties: {
    title: { type: String, value: "怎么交到手上" },
    items: { type: Array, value: [] }
  },
  methods: {
    onPick(e) {
      this.triggerEvent("pick", { id: e.currentTarget.dataset.id || "" });
    }
  }
});
