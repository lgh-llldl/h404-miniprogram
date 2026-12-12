Component({
  properties: {
    title: { type: String, value: "" },
    items: { type: Array, value: [] },
    imgErr: { type: Object, value: {} },
    emojiOnly: { type: Boolean, value: false }
  },
  methods: {
    onPick(e) {
      this.triggerEvent("pick", { id: e.currentTarget.dataset.id || "" });
    },
    onImgErr(e) {
      this.triggerEvent("imgerr", { id: e.currentTarget.dataset.id || "" });
    }
  }
});
