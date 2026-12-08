function toMenu(cat) {
  const q = cat ? ("?cat=" + cat) : "";
  wx.navigateTo({ url: "/pages/menu/menu" + q });
}

function toTab(path) {
  wx.switchTab({ url: path });
}

module.exports = { toMenu, toTab };
