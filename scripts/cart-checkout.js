"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { request } = require("../utils/vip");
const { findFood, foodImage, packagingOptions } = require("../data/menu");
const { calcTotal } = require("../utils/cart");
const { addressLine, contactLine, deliveryEtaText } = require("../utils/checkoutInfo");
const event = dataset => ({ currentTarget: { dataset } });
const root = path.join(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

require("./mock-mini").run(async ({ app, mount, routes, storage, submit }) => {
  const menu = mount("menu");
  const food = findFood("cheese-fire-noodle-box");
  const sauce = packagingOptions.find(option => option.id === "sauce").label;
  const line = (num = 2) => ({
    id: food.id,
    cartKey: food.id + "::local-check",
    name: food.name,
    price: food.price,
    num,
    packs: [sauce]
  });

  app.selectCart("hot_food");
  app.saveCart([line()]);
  await menu.onShow();
  routes.length = 0;
  await menu.checkout();
  assert.equal(menu.data.drawer, true, "checkout tap opens the cart drawer");
  assert.equal(routes.length, 0, "checkout tap does not navigate before review");
  assert.match(read("components/cart-drawer/cart-drawer.wxml"), /起送' : '选好了'/);
  const menuWxml = read("pages/menu/menu.wxml");
  const storeWxml = read("pages/store/store.wxml");
  for (const wxml of [menuWxml, storeWxml]) {
    assert.match(wxml, /<cart-drawer[^>]*cartlines="\{\{cart\}\}"/);
  }
  console.log("PASS 1 cart drawer opens before checkout");

  assert.equal(menu.data.cart.length, 1);
  assert.equal(menu.data.cart[0].image, foodImage(food.id));
  assert.equal(menu.data.cart[0].name, food.name);
  assert.equal(menu.data.cart[0].description, food.desc);
  assert.equal(menu.data.cart[0].packsText, sauce);
  assert.equal(menu.data.cart[0].line, (food.price * 2).toFixed(2));
  assert.equal(menu.data.quote.items[0].lineSubtotalFen, Math.round(food.price * 200));
  console.log("PASS 2 real image, name, specification and line amount");

  const oldTotal = menu.data.total;
  await menu.drawerChange({ detail: { key: food.id + "::local-check", delta: 1 } });
  assert.equal(menu.data.count, 3);
  assert.equal(menu.data.cart[0].num, 3);
  assert.equal(menu.data.total, (food.price * 3).toFixed(2));
  assert.notEqual(menu.data.total, oldTotal);
  assert.equal(menu.data.bill.subtotal, menu.data.total);
  await menu.drawerChange({ detail: { key: food.id + "::local-check", delta: -1 } });
  assert.equal(menu.data.count, 2);
  console.log("PASS 3 quantity, count and total stay in sync");

  const drawerWxml = read("components/cart-drawer/cart-drawer.wxml");
  assert.match(drawerWxml, /offer-wrap" wx:if="\{\{quote && !quote\.memberActive\}\}"/);
  assert.equal(menu.data.quote.memberActive, false);
  const regularTotal = menu.data.payTotal;
  await menu.togglePass();
  assert.equal(menu.data.buyPass, true);
  assert.equal(menu.data.quote.buyPass, true);
  assert.equal(menu.data.quote.passFen, 399);
  assert.notEqual(menu.data.payTotal, regularTotal);
  await menu.togglePass();
  assert.equal(menu.data.buyPass, false);

  await request("/mock/membership/activate", { channel: "hot_food", passId: "hot_food_pass" });
  await menu.refreshQuote();
  assert.equal(menu.data.quote.memberActive, true);
  assert.equal(menu.data.buyPass, false);
  const memberTotal = menu.data.payTotal;
  await menu.togglePass();
  assert.equal(menu.data.buyPass, false, "active members cannot add the same pass twice");
  assert.equal(menu.data.payTotal, memberTotal);
  console.log("PASS 4 pass offer only for non-members and requires an explicit opt-in");

  await request("/mock/reset", {});
  app.saveCart([line()]);
  await menu.onShow();
  await menu.checkout();
  await menu.togglePass();
  assert.equal(menu.data.quote.buyPass, true);
  menu.confirmCart();
  const review = menu.takeReview();
  assert.ok(review, "drawer hands its accepted quote to checkout");
  app.saveAddress({ ...app.globalData.address, name: "张同学" });
  const checkout = mount("checkout");
  checkout._review = review;
  await checkout.onShow();
  assert.deepEqual(
    checkout.data.cart.map(row => [row.id, row.cartKey, row.num, row.packs, row.image, row.line]),
    menu.data.cart.map(row => [row.id, row.cartKey, row.num, row.packs, row.image, row.line])
  );
  assert.equal(checkout.data.buyPass, true);
  assert.equal(checkout.data.quote.quoteId, menu.data.quote.quoteId);
  assert.equal(checkout.data.payTotal, menu.data.payTotal);
  console.log("PASS 5 cart and checkout inherit identical lines, quote and buyPass");

  assert.equal(addressLine({ dorm: "1号楼", room: "101", bed: "A" }), "1号楼 · 101寝室 · A床");
  assert.equal(contactLine({ ...app.globalData.address }, {}), "张同学  138****8000");
  assert.equal(contactLine({ dorm: "1号楼", room: "101", bed: "A", phone: "13800138000" }, {}), "138****8000");
  assert.equal(deliveryEtaText({ estimatedDeliveryText: "30–40 分钟" }), "30–40 分钟");
  assert.equal(deliveryEtaText({ fulfillment: { estimatedDeliveryMinutesMin: 20, estimatedDeliveryMinutesMax: 30 } }), "20–30 分钟");
  assert.equal(deliveryEtaText({}), "等待确认");
  assert.equal(checkout.data.addressText, "1号楼 · 614寝室 · 上铺A");
  assert.equal(checkout.data.etaText, "等待确认");
  const checkoutWxml = read("pages/checkout/checkout.wxml");
  assert.match(checkoutWxml, /预计送达时间/);
  assert.match(checkoutWxml, /配送与分装要求/);
  assert.doesNotMatch(checkoutWxml, /带送|专送|delivery-icon|delivery\.svg|配送方式|尽快送达|履约与分装/);
  assert.doesNotMatch(checkoutWxml, /components\/cart-drawer\/pass\.wxml|pass-offer|pass-title/);
  assert.match(checkoutWxml, /pass-action[\s\S]*取消加购/);
  assert.match(checkoutWxml, /《H404付费会员服务协议》/);
  assert.equal(fs.existsSync(path.join(root, "pages/checkout/delivery.svg")), false);
  console.log("PASS 6 address, dynamic ETA, packaging label and duplicate pass removal");

  await request("/mock/reset", {});
  app.saveCart([{ id: "sku_hot_a_800", cartKey: "sku_hot_a_800", name: "跨店测试 A", price: 8, num: 1 }]);
  const rules = mount("checkout");
  await rules.onShow();
  assert.equal(rules.data.quote.eligible, false);
  assert.equal(rules.data.quote.shortfallFen, 700);
  await request("/mock/membership/activate", { channel: "hot_food", passId: "hot_food_pass" });
  await rules.refreshQuote();
  assert.equal(rules.data.quote.memberActive, true);
  assert.equal(rules.data.quote.eligible, true);
  assert.equal(rules.data.quote.minimumSubtotalFen, 0);
  assert.equal(rules.data.quote.deliveryFeeFen, 0);

  await request("/mock/reset", {});
  app.saveCart([
    { id: "sku_hot_a_800", cartKey: "sku_hot_a_800", name: "跨店测试 A", price: 8, num: 1 },
    { id: "sku_hot_b_800", cartKey: "sku_hot_b_800", name: "跨店测试 B", price: 8, num: 1 }
  ]);
  const cross = mount("checkout");
  await cross.onShow();
  assert.equal(cross.data.quote.merchantCount, 2);
  assert.equal(cross.data.quote.subtotalFen, 1600);
  assert.equal(cross.data.quote.goodsTotalFen, 1700);
  assert.equal(cross.data.quote.deliveryFeeFen, 100);
  assert.equal(cross.data.quote.totalFen, 1700);
  assert.equal(cross.data.packOpts.length, packagingOptions.length);
  assert.ok(cross.data.packOpts.every(option => option.on));
  cross.togglePackaging();
  assert.equal(cross.data.packExpanded, true);
  cross.togglePack(event({ id: "seal" }));
  assert.equal(cross.data.packOpts.find(option => option.id === "seal").on, false);
  assert.equal(storage.h404_pack_opts.seal, false);
  console.log("PASS 7 member minimum, normal threshold, cross-store hot food and packaging");

  const authoritativeFen = cross.data.quote.totalFen;
  const lyingCart = app.globalData.cart.map(item => ({ ...item, price: 0.01 }));
  app.saveCart(lyingCart);
  cross.setData({
    total: "0.02", payTotal: "0.01",
    cart: cross.data.cart.map(item => ({ ...item, price: 0.01, line: "0.01" }))
  });
  await submit(cross);
  const order = storage.h404_orders[0];
  assert.ok(order);
  assert.equal(order.paidTotal, (authoritativeFen / 100).toFixed(2));
  assert.equal(order.paidTotal, "17.00");
  assert.equal(order.total, "17.00");
  assert.equal(app.globalData.cart.length, 0);
  console.log("PASS 8 submission keeps the server-authoritative quote");

  const checkoutCss = read("pages/checkout/checkout.wxss");
  const drawerCss = read("components/cart-drawer/cart-drawer.wxss");
  assert.match(checkoutCss, /overflow-x:\s*hidden/);
  assert.match(checkoutCss, /\.panel\s*\{[^}]*max-width:\s*100%/);
  assert.match(checkoutCss, /\.row\s*\{[^}]*min-width:\s*0/);
  assert.match(checkoutCss, /\.grow[^}]*min-width:\s*0/);
  assert.match(checkoutCss, /\.photo[^}]*flex:\s*none/);
  assert.match(checkoutCss, /\.dock\s*\{[^}]*box-sizing:\s*border-box/);
  assert.match(checkoutCss, /\.pay-sum[^}]*min-width:\s*0/);
  assert.match(drawerCss, /\.meta[^}]*min-width:\s*0/);
  assert.doesNotMatch(checkoutCss, /overflow-x:\s*(auto|scroll)/);
  console.log("PASS 9 responsive constraints prevent horizontal overflow");
  console.log("cart checkout acceptance ok");
}).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
