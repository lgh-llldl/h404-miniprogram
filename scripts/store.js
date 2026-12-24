// Standalone Node test. All storage and navigation remain in memory.
const assert = require("node:assert/strict");
const { foods: catalog, variant } = require("../pages/store/catalog");
const foods = ["chips", "konjac", "sausage", "noodles", "cola", "tea"].map(key =>
  catalog.find(food => food.id === "shop-" + key));
const { startReorder } = require("../utils/reorder");
const { calcTotal } = require("../utils/cart");
require("./mock-mini").run(async ({ app, storage, mount, submit }) => {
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
    await checkout.onShow();
    for (const p of [store, bag, checkout]) assert.equal(p.data.total, expected);
    const paid = (Number(expected) + 0.50).toFixed(2);
    assert.equal(checkout.data.payTotal, paid);
    assert.deepEqual(checkout.data.packOpts, []);
    const lines = structuredClone(app.globalData.cart);
    checkout._paid = false;
    if (Number(expected) < 7.5) {
      assert.equal(checkout.data.quote.eligible, false);
      checkout.pay();
      assert.deepEqual(app.globalData.cart, lines);
      await checkout.togglePass();
      assert.equal(checkout.data.quote.eligible, true);
      await checkout.togglePass();
      assert.equal(checkout.data.quote.eligible, false);
      console.log("PASS preview", expected);
      continue;
    }
    await submit(checkout);
    const order = storage.h404_orders[0];
    assert.equal(order.total, paid);
    assert.deepEqual(order.items, lines);
    app.saveCart([]);
    startReorder(order);
    checkout._paid = false;
    assert.deepEqual(app.globalData.cart, lines);
    assert.equal(calcTotal(app.globalData.cart).toFixed(2), expected);
    console.log("PASS", expected);
  }
  store.clearCart();
  app.selectCart("hot_food");
  app.saveCart([{ id: "test-hot", price: 10.99, num: 1 }]);
  store.onShow();
  add(2);
  assert.equal(store.data.total, "1.20");
  store.drawerChange({ detail: { key: variant(foods[2]).cartKey, delta: -1 } });
  assert.equal(store.data.total, "0.00");
  app.selectCart("hot_food");
  assert.equal(calcTotal(app.globalData.cart), 10.99);
  console.log("store ok");
}).catch(err => { console.error(err); process.exitCode = 1; });
