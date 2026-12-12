const { calcCount, cloneLines } = require("./cart");

function reorderMode(currentCount, nextCount) {
  if (!(Number(nextCount) > 0)) return "empty";
  if (Number(currentCount) > 0) return "confirm";
  return "replace";
}

function startReorder(order) {
  if (!order) return;
  const items = cloneLines(order.items);
  const mode = reorderMode(calcCount(getApp().globalData.cart || []), calcCount(items));
  if (mode === "empty") {
    wx.showToast({ title: "这单没有餐品", icon: "none" });
    return;
  }
  const apply = () => {
    const app = getApp();
    app.saveCart(items);
    if (order.address) app.saveAddress(order.address);
    wx.navigateTo({ url: "/pages/checkout/checkout" });
  };
  if (mode === "confirm") {
    wx.showModal({
      title: "换成这单",
      content: "袋子里还有刚选的餐。再来一单会换成这单，原来的餐会拿掉。",
      confirmText: "换成这单",
      cancelText: "先留着",
      success(res) {
        if (res.confirm) apply();
      }
    });
    return;
  }
  apply();
}

module.exports = { reorderMode, startReorder };
