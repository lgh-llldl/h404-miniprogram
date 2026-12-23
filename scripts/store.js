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
global.wx = {
  getStorageSync: k => storage[k],
  setStorageSync(k, v) { storage[k] = v; },
  navigateTo() {}, redirectTo() {}, getWindowInfo: () => ({ windowWidth: 375 })
};
require("../utils/hours").isOpen = () => true;
function mount(name) {
  let page;
  global.Page = config => { page = config; };
  require("../pages/" + name + "/" + name);
  page.setData = (patch, cb) => { Object.assign(page.data, patch); if (cb) cb(); };
  return page;
}
const store = mount("store");
const checkout = mount("checkout");
const bag = mount("cart");
const event = dataset => ({ currentTarget: { dataset } });
store.onShow();
assert.deepEqual(store.data.sections.map(s => s.rows.length), [6, 3, 1, 2]);
store.search({ detail: { value: "酸菜" } });
assert.equal(store.data.sections[0].rows[0].id, "shop-noodles");
store.tapTab(event({ id: 2 }));
assert.equal(store.data.anchor, "section2");
store.scroll({ detail: { scrollTop: 605 } });
assert.equal(store.data.active, 1);
function add(i, size = 0, flavor = 0) {
  const food = foods[i];
  store.adjust(event({ id: food.id, delta: 1 }));
  if (food.group) {
    store.choose(event({ group: "size", index: size }));
    store.choose(event({ group: "flavor", index: flavor }));
    assert.equal(store.data.choice.price, food.price + size);
    store.confirm();
  }
}
for (const i of [0, 3]) {
  for (const size of [0, 1]) foods[i].flavors.forEach((_, j) => add(i, size, j));
}
assert.equal(store.data.cart.length, 10);
store.clearCart();
const cases = [
  ["3.00", [[0]]],
  ["8.00", [[0,1],[0,1]]],
  ["3.00", [[1],[1],[1]]],
  ["3.60", [[2],[2],[2]]],
  ["9.00", [[3],[3,1]]],
  ["8.00", [[4],[4],[5]]],
  ["14.70", [[0],[1],[2],[3],[4],[5]]],
  ["16.70", [[0,1],[1],[2],[3,1],[4],[5]]]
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
add(2);
assert.equal(store.data.total, "12.19");
store.drawerChange({ detail: { key: variant(foods[2]).cartKey, delta: -1 } });
assert.equal(store.data.total, "10.99");
