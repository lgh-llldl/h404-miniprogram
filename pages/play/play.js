Page({
  data: { dorms: ["1号楼", "2号楼", "3号楼", "4号楼"] },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
  },
  toastJoin() {
    wx.showToast({ title: "班长建群后贴码", icon: "none" });
  }
});
