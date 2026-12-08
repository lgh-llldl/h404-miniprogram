Page({
  data: {
    coupons: [
      { id: "c1", title: "崩溃星期三 · 四人桶券", desc: "周三可用 · 人工核销 · 寝室局", tag: "¥39.9", claimed: false },
      { id: "c2", title: "新客独行盒减 2 元", desc: "首单床位专送可用", tag: "-¥2", claimed: false },
      { id: "c3", title: "多酱两包", desc: "加购分装 · 不渗油", tag: "赠酱", claimed: false },
      { id: "c4", title: "室友裂变券", desc: "分享寝室群后人工发", tag: "裂变", claimed: false }
    ]
  },
  onShow() {
    const claimed = wx.getStorageSync("h404_claimed") || {};
    const coupons = this.data.coupons.map((c) => ({ ...c, claimed: !!claimed[c.id] }));
    // keep titles from initial if already mutated
    const base = [
      { id: "c1", title: "崩溃星期三 · 四人桶券", desc: "周三可用 · 人工核销 · 寝室局", tag: "¥39.9" },
      { id: "c2", title: "新客独行盒减 2 元", desc: "首单床位专送可用", tag: "-¥2" },
      { id: "c3", title: "多酱两包", desc: "加购分装 · 不渗油", tag: "赠酱" },
      { id: "c4", title: "室友裂变券", desc: "分享寝室群后人工发", tag: "裂变" }
    ].map((c) => ({ ...c, claimed: !!claimed[c.id] }));
    this.setData({ coupons: base });
  },
  claim(e) {
    const id = e.currentTarget.dataset.id;
    const claimed = wx.getStorageSync("h404_claimed") || {};
    claimed[id] = true;
    wx.setStorageSync("h404_claimed", claimed);
    this.onShow();
    wx.showToast({ title: "已领取 · 班长核销", icon: "none" });
  },
  goMenu() { wx.navigateTo({ url: "/pages/menu/menu" }); }
});
