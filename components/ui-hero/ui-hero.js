Component({
  properties: {
    slides: { type: Array, value: [] }
  },
  methods: {
    onPick(e) {
      this.triggerEvent("pick", {
        id: e.currentTarget.dataset.id || "",
        index: Number(e.currentTarget.dataset.index) || 0
      });
    }
  }
});
