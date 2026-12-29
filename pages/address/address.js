const { dorms } = require("../../data/dorms");
const { BED_PRESETS, missingField, normalizeRoom, normalizePhone } = require("../../utils/place");
const { addressExit } = require("../../utils/nav");
const { localTest, saveTestAddress } = require("../../utils/bedAddress");
Page({
  onShow() { this.setData({ returning: false }); },
  onHide() { clearTimeout(this._returnTimer); },
  onUnload() { this._gone = true; clearTimeout(this._returnTimer); },
  data: { dorms, beds: BED_PRESETS, dormIndex: 0, room: "", bed: "", phone: "", returning: false, saving: false, next: "" },
  onLoad(query = {}) {
    const current = getApp().globalData.address || {};
    const saved = localTest && current.owner && current.owner !== require("../../utils/auth").getSession()?.userId
      ? {} : current;
    this.setData({ next: query.next || "", dormIndex: saved.dorm ? dorms.indexOf(saved.dorm) : 0,
      room: saved.room || "", bed: BED_PRESETS.includes(saved.bed) ? saved.bed : "", phone: saved.phone || "" });
  },
  edit(patch) { if (!this.data.saving && !this.data.returning) this.setData(patch); },
  pickDorm(e) { this.edit({ dormIndex: Number(e.currentTarget.dataset.index) }); },
  pickBed(e) { this.edit({ bed: String(e.currentTarget.dataset.bed) }); },
  onRoom(e) { this.edit({ room: e.detail.value }); },
  onPhone(e) { this.edit({ phone: e.detail.value }); },
  async save() {
    if (this.data.returning || this.data.saving) return;
    const { dorms, next } = this.data;
    let dormIndex = Number(this.data.dormIndex);
    if (!dorms[dormIndex]) return wx.showToast({ title: "请重新选择宿舍楼", icon: "none" });
    const room = normalizeRoom(this.data.room);
    const bed = String(this.data.bed || "").trim();
    const phone = normalizePhone(this.data.phone);
    const why = missingField(room, bed, phone);
    if (why) {
      wx.showToast({ title: why, icon: "none" });
      return;
    }
    const address = { dorm: dorms[dormIndex], room: room, bed: bed, phone: phone };
    this.setData({ saving: true });
    try {
      if (localTest) await saveTestAddress(address);
      if (this._gone) return;
      getApp().saveAddress(address);
    } catch (err) {
      if (!this._gone) wx.showToast({ title: err.code === "VALIDATION_ERROR" ? "此楼栋暂不可用，请核对" : "地址未保存，请重试", icon: "none" });
      return;
    } finally {
      if (!this._gone) this.setData({ saving: false });
    }
    this.setData({ returning: true });
    const fail = () => {
      this.setData({ returning: false });
      wx.showToast({ title: "地址已保存，请重试跳转", icon: "none" });
    };
    const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
    const prev = pages.length >= 2 ? pages[pages.length - 2] : null;
    const exit = addressExit(next, prev && prev.route);
    if (exit === "redirect") {
      wx.redirectTo({ url: "/pages/checkout/checkout", fail });
      return;
    }
    if (exit === "back") {
      wx.navigateBack({ fail });
      return;
    }
    wx.showToast({ title: "已保存", icon: "none" });
    this._returnTimer = setTimeout(() => wx.navigateBack({ fail: () => wx.switchTab({ url: "/pages/profile/profile", fail }) }), 400);
  }
});
