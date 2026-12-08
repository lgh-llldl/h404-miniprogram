Page({
  data: {
    note: "",
    presets: ["当面交 · 不进柜", "放到寝室门口敲门", "找楼长交接", "少打电话发微信", "不要辣", "多拿酱", "酱薯条分装保脆"]
  },
  onLoad(q) {
    this.setData({ note: decodeURIComponent(q.note || "") || "当面交 · 不进柜" });
  },
  pick(e) {
    const t = e.currentTarget.dataset.t;
    const note = this.data.note.includes(t) ? this.data.note : (this.data.note ? this.data.note + "；" + t : t);
    this.setData({ note: note.slice(0, 50) });
  },
  onInput(e) { this.setData({ note: e.detail.value }); },
  save() {
    const pages = getCurrentPages();
    const prev = pages[pages.length - 2];
    if (prev) prev.setData({ note: this.data.note });
    wx.navigateBack();
  }
});
