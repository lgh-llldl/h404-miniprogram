Component({
  properties: {
    title: { type: String, value: "履约与分装" },
    tip: { type: String, value: "" },
    options: { type: Array, value: [] }
  },
  methods: {
    onToggle(e) {
      this.triggerEvent("toggle", { id: e.currentTarget.dataset.id });
    }
  }
});
