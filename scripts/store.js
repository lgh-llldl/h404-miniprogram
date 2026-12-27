// Standalone Node test. All storage and navigation remain in memory.
const assert = require("node:assert/strict");
const { foods, variant } = require("../pages/store/catalog");
const { startReorder } = require("../utils/reorder");
const { calcTotal } = require("../utils/cart");
const storage = {};
const app = {
  globalData: { cart: [], address: { dorm: "1号楼", room: "614", bed: "上铺A" } },
  saveAddress(address) { this.globalData.address = address; },
  saveCart(cart) { this.globalData.cart = cart; }
};
global.getApp = () => app;
let stackDepth = 2;
global.getCurrentPages = () => Array(stackDepth);
global.wx = {
  getStorageSync: k => storage[k],
  setStorageSync(k, v) { storage[k] = v; },
  navigateTo({ url }) { this.lastUrl = url; }, redirectTo({ url }) { this.redirectedUrl = url; }, getWindowInfo: () => ({ windowWidth: 375, windowHeight: 760, statusBarHeight: 44 }), getMenuButtonBoundingClientRect: () => ({ top: 50, left: 280, height: 32 })
};
require("../utils/hours").isOpen = () => true;
function mount(name, entry = name) {
  let page;
  global.Page = config => { page = config; };
  require("../pages/" + name + "/" + entry);
  page.setData = (patch, cb) => { Object.assign(page.data, patch); if (cb) cb(); };
  const drawer = { setStoreItems: items => { page.drawerItems = items; } };
  page.selectComponent = selector => selector === "#store-cart-drawer" ? drawer : null;
  return page;
}
const store = mount("store");
const checkout = mount("checkout");
const bag = mount("cart");
const event = dataset => ({ currentTarget: { dataset } });
store.onShow();
assert.deepEqual(store.data.rows, foods);
assert.equal(new Set(foods.map(f => f.id)).size, 9);
assert.deepEqual(foods.map(f => f.cents), [250, 250, 300, 100, 400, 350, 120, 100, 100]);
assert.deepEqual(foods.filter(f => f.badge), [foods[0], foods[1], foods[2], foods[4]]);
assert.deepEqual(foods.map(f => f.flavors.length), [0, 0, 2, 4, 2, 3, 0, 0, 0]);
assert.deepEqual(foods.slice(0, 2).map(f => f.name), ["可口可乐（有糖）500ml", "可口可乐（无糖）500ml"]);
foods.forEach((food, i) => {
  assert.ok(food.image.startsWith("/pages/store/0" + (i + 1) + "-"));
  assert.ok(require("node:fs").existsSync(__dirname + "/.." + food.image));
});
for (const [id, indices] of [[1, [2,3,7,8]], [2, [4,5,6]], [3, [0,1]]]) {
  store.tapTab(event({ id }));
  assert.equal(store.data.active, id);
  assert.deepEqual(store.data.rows, indices.map(i => foods[i]));
}
store.search({ detail: { value: "酸菜" } });
assert.deepEqual(store.data.rows, [foods[5]]);
store.search({ detail: { value: "泡面" } });
assert.deepEqual(store.data.rows, [foods[4], foods[5]]);
store.promote();
assert.deepEqual(store.data.rows, foods);
function add(i, flavor = 0, extra = 0) {
  const food = foods[i];
  store.adjust(event({ id: food.id, delta: 1 }));
  if (food.flavors.length) {
    store.choose(event({ index: flavor }));
    assert.deepEqual(store.data.choice.packs, [food.flavors[flavor]]);
    assert.equal(store.data.choice.price, food.price);
    store.changeNum(event({ delta: -1 }));
    assert.equal(store.data.num, 1);
    for (let j = 0; j < extra; j++) store.changeNum(event({ delta: 1 }));
    store.confirm();
  }
  assert.equal(store.data.food, null);
}
foods.forEach((food, i) => food.flavors.forEach((_, j) => add(i, j)));
add(2, 0, 2);
assert.equal(store.data.cart.length, 11);
assert.equal(store.data.cart[0].num, 4);
store.toggleDrawer();
assert.ok(store.data.drawer);
store.checkout();
assert.equal(wx.lastUrl, "/pages/checkout/checkout");
assert.equal(store.data.drawer, false);
const cases = [
  ["2.50", [[0]]],
  ["5.00", [[0],[1]]],
  ["9.00", [[2,1,1],[2,1]]],
  ["3.00", [[3,0],[3,1],[3,3]]],
  ["3.60", [[6],[6],[6]]],
  ["7.50", [[4,1],[5,2]]],
  ["19.70", foods.map((_, i) => [i])]
];
for (const [expected, entries] of cases) {
  store.clearCart();
  entries.forEach(args => add(...args));
  bag.onShow();
  checkout.onShow();
  for (const p of [store, bag, checkout]) assert.equal(p.data.total, expected);
  assert.equal(checkout.data.payTotal, expected);
  assert.deepEqual(checkout.data.packOpts, []);
  const lines = structuredClone(app.globalData.cart);
  checkout._paid = false;
  checkout.doPay();
  const order = storage.h404_orders[0];
  assert.equal(order.total, expected);
  assert.deepEqual(order.items, lines);
  startReorder(order);
  assert.deepEqual(app.globalData.cart, lines);
  assert.equal(calcTotal(app.globalData.cart).toFixed(2), expected);
  console.log("PASS", expected);
}
store.clearCart();
app.saveCart([{ id: "test-hot", price: 10.99, num: 1 }]);
add(6);
assert.equal(store.data.total, "12.19");
store.drawerChange({ detail: { key: variant(foods[6]).cartKey, delta: -1 } });
assert.equal(store.data.total, "10.99");

const fs = require("node:fs");
const detail = mount("store", "detail");
const detailMarkup = fs.readFileSync(__dirname + "/../pages/store/detail.wxml", "utf8");
const expectedPairings = [
  [2, 3, 7], [2, 3, 7], [0, 3, 8], [0, 2, 5], [6, 3, 0],
  [6, 0, 2], [5, 4], [0, 2], [0, 2]
];
assert.equal(foods[6].desc, "泡面绝配 · 弹嫩解馋");
assert.equal(foods[7].desc, "香葱酥脆 · 校园经典");
assert.equal(foods[2].name, "乐事薯片（30g）");
assert.equal(foods[5].name, "统一方便面（袋装，配碗）");
for (const i of [6, 7]) {
  const jpeg = fs.readFileSync(__dirname + "/.." + foods[i].image);
  assert.equal(jpeg.readUInt16BE(0), 0xffd8);
}
for (const [index, product] of foods.entries()) {
  detail.onLoad({ id: product.id });
  detail.onShow();
  assert.deepEqual(detail.data.product, product);
  const recommendations = detail.data.recommendations.map(item => item.id);
  assert.deepEqual(recommendations, expectedPairings[index].map(i => foods[i].id));
  assert.equal(new Set(recommendations).size, recommendations.length);
  assert.ok(!recommendations.includes(product.id));
  const flavor = detail.data.attributes.find(item => item.label === "商品口味");
  assert.equal(flavor?.value || "", product.flavors.join("、"));
  assert.equal(detail.data.reviews.length, 0);
}
assert.equal((detailMarkup.match(/wx:if="{{reviews.length > 0}}"/g) || []).length, 2);
assert.ok(require("../app.json").subPackages.find(pkg => pkg.root === "pages/store").pages.includes("detail"));

store.clearCart();
store.tapTab(event({ id: 1 }));
store.search({ detail: { value: "薯片" } });
const { active, query, rows, anchor } = store.data;
store.detail(event({ id: foods[2].id }));
assert.equal(wx.lastUrl, "/pages/store/detail?id=" + foods[2].id);
detail.onLoad({ id: foods[2].id });
detail.onShow();
detail.adjustProduct(event({ delta: 1 }));
detail.adjustProduct(event({ delta: 1 }));
assert.equal(detail.data.selectedQty, 2);
detail.selectFlavor(event({ index: 1 }));
assert.equal(detail.data.selectedQty, 0);
detail.adjustProduct(event({ delta: 1 }));
assert.deepEqual(detail.data.cart.map(line => [line.cartKey, line.packsText, line.num]), [
  [variant(foods[2], 0).cartKey, "番茄味", 2],
  [variant(foods[2], 1).cartKey, "黄瓜味", 1]
]);
assert.equal(new Set(detail.data.cart.map(line => line.cartKey)).size, 2);
detail.toggleDrawer();
assert.ok(detail.data.drawer);
assert.deepEqual(detail.drawerItems, detail.data.cart);
detail.drawerChange({ detail: { key: variant(foods[2], 1).cartKey, delta: -1 } });
assert.equal(detail.data.selectedQty, 0);
assert.equal(detail.drawerItems.length, 1);
detail.checkout();
assert.equal(wx.lastUrl, "/pages/checkout/checkout");
checkout.onShow();
assert.equal(checkout.data.total, "6.00");
store.onShow();
assert.deepEqual([store.data.active, store.data.query, store.data.rows, store.data.anchor], [active, query, rows, anchor]);
assert.equal(store.data.counts[foods[2].id], 2);
assert.equal(store.data.total, detail.data.total);

detail.onLoad({ id: foods[6].id });
detail.onShow();
detail.adjustProduct(event({ delta: 1 }));
assert.equal(detail.data.selectedQty, 1);
assert.equal(detail.data.cart.find(line => line.id === foods[6].id).image, foods[6].image);
detail.adjustProduct(event({ delta: -1 }));
assert.equal(detail.data.selectedQty, 0);
assert.ok(!detail.data.cart.some(line => line.id === foods[6].id));
detail.addRecommendation(event({ id: foods[5].id }));
assert.equal(detail.data.food, foods[5]);
assert.equal(wx.lastUrl, "/pages/checkout/checkout");
detail.choose(event({ index: 2 }));
detail.confirm();
assert.equal(detail.data.cart.find(line => line.id === foods[5].id).packsText, "老坛酸菜牛肉面");
stackDepth = 8;
detail.detail(event({ id: foods[4].id }));
assert.equal(wx.redirectedUrl, "/pages/store/detail?id=" + foods[4].id);

detail.sectionOffsets = { pairings: 310 };
detail.onPageScroll({ scrollTop: 0 });
assert.equal(detail.data.sticky, false);
detail.onPageScroll({ scrollTop: 230 });
assert.equal(detail.data.sticky, true);
assert.equal(detail.data.section, "product");
detail.onPageScroll({ scrollTop: 310 });
assert.equal(detail.data.section, "pairings");

// A short detail page can end before the regular sticky threshold.
detail.maxScroll = 218;
detail.sectionOffsets = { pairings: 218 };
detail.onPageScroll({ scrollTop: 200 });
assert.deepEqual([detail.data.sticky, detail.data.section], [true, "product"]);
detail.onPageScroll({ scrollTop: 217 });
assert.deepEqual([detail.data.sticky, detail.data.section], [true, "pairings"]);
detail.onPageScroll({ scrollTop: 0 });
assert.deepEqual([detail.data.sticky, detail.data.section], [false, "product"]);
detail.clearCart();
assert.equal(detail.data.count, 0);
assert.equal(detail.data.drawer, false);
console.log("PASS store detail, recommendations, shared cart and sticky navigation");
