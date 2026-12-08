Component({
  properties: {
    kicker: { type: String, value: "床位码" },
    title: { type: String, value: "" },
    sub: { type: String, value: "" },
    action: { type: String, value: "出示" }
  },
  methods: {
    onPick() {
      this.triggerEvent("pick", { id: "member" });
    }
  }
});
