Component({
  properties: {
    value: { type: Number, value: 1 },
    min: { type: Number, value: 0 }
  },
  methods: {
    onMinus() {
      const next = Math.max(this.data.min, Number(this.data.value) - 1);
      this.triggerEvent("change", { value: next, delta: -1 });
    },
    onPlus() {
      const next = Number(this.data.value) + 1;
      this.triggerEvent("change", { value: next, delta: 1 });
    }
  }
});
