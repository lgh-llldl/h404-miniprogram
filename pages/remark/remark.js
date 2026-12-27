const { randomTip } = require("../../data/tips");
const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { readNoteQuery, applyPreset, decoratePresets } = require("../../utils/remark");

Page({
  data: {
    hoursText: statusText(),
    tip: randomTip(),
    note: "",
    presets: decoratePresets(""),
    fullHint: ""
  },
  onLoad(q) {
    const decoded = readNoteQuery(q && q.note);
    const note = decoded || taste.delivery;
    this.setData({ note: note, presets: decoratePresets(note), fullHint: "" });
  },
  pick(e) {
    const result = applyPreset(this.data.note, e.currentTarget.dataset.t);
    this.setData({
      note: result.note || taste.delivery,
      presets: decoratePresets(result.note || taste.delivery),
      fullHint: result.full ? "这句话放不下了，先删一句再加" : ""
    });
  },
  onInput(e) {
    const note = e.detail.value || "";
    this.setData({ note: note, presets: decoratePresets(note), fullHint: "" });
  },
  save() {
    if (this._returning) return;
    this._returning = true;
    const pages = getCurrentPages();
    const prev = pages[pages.length - 2];
    const note = (this.data.note || "").trim() || taste.delivery;
    if (prev) {
      prev._pendingNote = note;
      prev.setData({ note: note });
    }
    wx.navigateBack({
      fail: () => {
        this._returning = false;
        wx.showToast({ title: "返回失败，请重试", icon: "none" });
      }
    });
  }
});
