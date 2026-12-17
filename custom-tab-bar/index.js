Component({
  data: { selected: -1 },
  methods: {
    switchTab(e) {
      const { path, index } = e.currentTarget.dataset;
      if (Number(index) !== this.data.selected) wx.switchTab({ url: path });
    }
  }
});
