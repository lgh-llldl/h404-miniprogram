Component({
  properties: {
    items: { type: Array, value: [] }
  },
  methods: {
    onPick(e) {
      this.triggerEvent("pick", { id: e.currentTarget.dataset.id || "" });
    }
  }
});
