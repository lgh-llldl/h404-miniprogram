/** Keep menu and the full bag on one stack, and open a dish by id. */

function menuUrl(cat) {
  const id = String(cat || "").trim();
  return id ? "/pages/menu/menu?cat=" + encodeURIComponent(id) : "/pages/menu/menu";
}

function goodsUrl(id) {
  const food = String(id || "").trim();
  return food ? "/pages/goods/goods?id=" + encodeURIComponent(food) : menuUrl();
}

function cartUrl() {
  return "/pages/cart/cart";
}

function menuBackDelta(routes) {
  const list = routes || [];
  for (let i = list.length - 1; i >= 0; i--) {
    const route = String(list[i] || "").replace(/^\//, "");
    if (route.indexOf("pages/menu/menu") === 0) {
      const delta = list.length - 1 - i;
      return delta > 0 ? delta : 0;
    }
  }
  return 0;
}

function toMenu(cat) {
  const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
  const delta = cat ? 0 : menuBackDelta(pages.map((p) => p.route));
  if (delta > 0) {
    wx.navigateBack({ delta: delta });
    return;
  }
  wx.navigateTo({ url: menuUrl(cat) });
}

function toGoods(id) {
  wx.navigateTo({ url: goodsUrl(id) });
}

function toCart() {
  wx.navigateTo({ url: cartUrl() });
}

function toTab(path) {
  wx.switchTab({ url: path });
}

/** After saving a bed: don't stack a second checkout on top of the one already open. */
function addressExit(next, prevRoute) {
  if (String(next || "") !== "checkout") return "toast-back";
  const route = String(prevRoute || "").replace(/^\//, "");
  if (route.indexOf("pages/checkout/checkout") === 0) return "back";
  return "redirect";
}

module.exports = { menuUrl, goodsUrl, cartUrl, menuBackDelta, toMenu, toGoods, toCart, toTab, addressExit };
