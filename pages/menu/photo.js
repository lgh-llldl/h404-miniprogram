Component({
  properties: {
    src: String,
    mode: { type: String, value: "aspectFill" }
  },
  methods: {
    onError(e) { this.triggerEvent("error", e.detail); }
  }
});
