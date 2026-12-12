Component({
  properties: {
    title: { type: String, value: "常用" },
    items: { type: Array, value: [] }
  },
  methods: {
    onPick(e) {
      this.triggerEvent("pick", { id: e.currentTarget.dataset.id || "" });
    }
  }
});
