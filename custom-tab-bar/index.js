Component({
  data: { selected: -1 },
  methods: {
    switchTab(e) {
      const { path, index } = e.currentTarget.dataset;
      if (this._switching || Number(index) === this.data.selected) return;
      this._switching = true;
      wx.switchTab({
        url: path,
        success: () => { this._switching = false; },
        fail: () => {
          this._switching = false;
          wx.showToast({ title: "切换失败，请重试", icon: "none" });
        }
      });
    }
  }
});
