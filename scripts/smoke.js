const assert = require("assert");
const { categories, findFood, packagingOptions, foodImage } = require("../data/menu");
const { calcTotal, calcCount, upsert, changeQty, qtyOf } = require("../utils/cart");
const { money, maskPhone } = require("../utils/format");
const { hash } = require("../utils/qrdraw");

assert.ok(categories.length >= 4);
assert.strictEqual(findFood("bucket-4").price, 39.9);
assert.ok(findFood("wedges"));
assert.ok(packagingOptions.some((p) => p.id === "face"));
assert.ok(foodImage("bucket-4").includes("bucket-4"));

let cart = [];
cart = upsert(cart, { id: "bucket-4", name: "崩溃四人桶", price: 39.9, num: 1 });
cart = upsert(cart, { id: "bucket-4", name: "崩溃四人桶", price: 39.9, num: 1 });
assert.strictEqual(calcCount(cart), 2);
assert.strictEqual(calcTotal(cart), 79.8);
cart = changeQty(cart, "bucket-4", -1);
assert.strictEqual(qtyOf(cart, "bucket-4"), 1);
assert.strictEqual(money(39.9), "39.90");
assert.strictEqual(maskPhone("13812345678"), "138****5678");
assert.strictEqual(hash("H404|B1"), hash("H404|B1"));
assert.notStrictEqual(hash("H404|B1"), hash("H404|B2"));
const { dorms } = require("../data/dorms");
assert.strictEqual(dorms.length, 4);
const coupons = require("../data/coupons");
assert.ok(coupons.COUPONS.length >= 4);
assert.strictEqual(coupons.claimedCount(), 0);
assert.strictEqual(coupons.claimedCount({}), 0);
assert.strictEqual(coupons.claimedCount({ c1: true, c2: true, c3: true }), 3);
assert.strictEqual(coupons.claimedCount({ c2: true, missing: true }), 1);
assert.strictEqual(coupons.getSelected(), null);
assert.strictEqual(coupons.getSelected("c2").off, 2);
assert.strictEqual(coupons.couponLabel(null), "暂未选券");
assert.strictEqual(coupons.couponLabel(coupons.getSelected("c2")), "新客独行盒减 2 元 -¥2");
assert.strictEqual(coupons.couponLabel(coupons.getSelected("c1")), "崩溃星期三 · 四人桶券");
const taste=require("../utils/taste");
assert.ok(taste.line.includes("当面交"));
const fs=require("fs");
assert.ok(fs.existsSync(require("path").join(__dirname,"../components/cart-drawer/cart-drawer.js")));
assert.ok(fs.existsSync(require("path").join(__dirname,"../components/pack-bar/pack-bar.js")));
const hours=require("../utils/hours");
assert.strictEqual(typeof hours.isOpen, "function");
assert.ok(hours.statusText(12).includes("营业")||hours.statusText(12).includes("专送"));

const { filterMenu, countFoods, rememberSearch, recentAside, HOT_WORDS } = require("../utils/search");
const { shareCard } = require("../utils/share");
const before = categories[0].foods.length;
const wedges = filterMenu(categories, "土豆条");
assert.strictEqual(countFoods(wedges), 1);
assert.strictEqual(wedges[0].foods[0].id, "wedges");
assert.strictEqual(categories[0].foods.length, before);
const buckets = filterMenu(categories, "崩溃四人桶");
assert.strictEqual(countFoods(buckets), 1);
assert.ok(filterMenu(categories, "COLA").some((c) => c.foods.some((f) => f.id === "drink-cola")));
assert.ok(filterMenu(categories, "夜宵").some((c) => c.foods.some((f) => f.id === "night-fix")));
assert.ok(filterMenu(categories, "39.9").some((c) => c.foods.some((f) => f.id === "bucket-4")));
assert.strictEqual(countFoods(filterMenu(categories, "没有这道菜xyz")), 0);
const allIds = [];
filterMenu(categories, "").forEach((c) => c.foods.forEach((f) => allIds.push(f.id)));
assert.ok(allIds.filter((id) => id === "bucket-4").length >= 2);
assert.deepStrictEqual(rememberSearch(["薯条", "桶"], "薯条"), ["薯条", "桶"]);
assert.deepStrictEqual(rememberSearch(["a", "b", "c", "d", "e", "f"], "g"), ["g", "a", "b", "c", "d", "e"]);
assert.deepStrictEqual(recentAside(["四人桶", "土豆条"], HOT_WORDS), ["土豆条"]);
["home", "menu", "goods", "bed", "coupon", "play", "reorder"].forEach((scene) => {
  const card = shareCard(scene, {
    id: "bucket-4",
    name: "崩溃四人桶",
    price: 39.9,
    cat: "wed",
    catName: "崩溃星期三",
    bound: true,
    place: "1号楼 101室 上铺"
  });
  assert.ok(card.title && card.path);
  assert.ok(card.title.length <= 40);
  assert.ok(!/肯德基|KFC|kfc/.test(card.title + card.path));
});
assert.ok(shareCard("goods", { id: "wedges", name: "脆薯角", price: 9.9 }).path.includes("wedges"));
assert.strictEqual(shareCard("bed", { bound: false }).path, "/pages/member/member");
let packed = [];
packed = upsert(packed, { id: "fries-l", cartKey: "fries-l::a", name: "大份薯条", price: 8.9, num: 1, packs: ["酱料分装"] });
packed = upsert(packed, { id: "fries-l", cartKey: "fries-l::b", name: "大份薯条", price: 8.9, num: 1, packs: [] });
assert.strictEqual(packed.length, 2);
assert.strictEqual(calcCount(packed), 2);
const { round2 } = require("../utils/format");
const { quote } = require("../utils/quote");
assert.strictEqual(round2(39.9 * 2), 79.8);
const c1 = coupons.getSelected("c1");
const c2 = coupons.getSelected("c2");
const c3 = coupons.getSelected("c3");
const c4 = coupons.getSelected("c4");
const low = quote({ items: [{ id: "confess", price: 1.99, num: 1 }], coupon: c2, weekday: 1 });
assert.strictEqual(low.couponOk, false);
assert.strictEqual(low.pay, 1.99);
assert.ok(low.couponReason.indexOf("还差") === 0);
const cut = quote({ items: [{ id: "solo", price: 10.99, num: 1 }], coupon: c2, weekday: 1 });
assert.strictEqual(cut.couponOk, true);
assert.strictEqual(cut.off, 2);
assert.strictEqual(cut.payText, "8.99");
const wed = quote({ items: [{ id: "bucket-4", price: 39.9, num: 1 }], coupon: c1, weekday: 3 });
assert.strictEqual(wed.couponOk, true);
assert.strictEqual(wed.off, 0);
assert.strictEqual(wed.pay, 39.9);
const mon = quote({ items: [{ id: "bucket-4", price: 39.9, num: 1 }], coupon: c1, weekday: 1 });
assert.strictEqual(mon.couponOk, false);
assert.ok(mon.couponReason.indexOf("星期三") >= 0);
const noBucket = quote({ items: [{ id: "solo", price: 15.9, num: 1 }], coupon: c1, weekday: 3 });
assert.strictEqual(noBucket.couponOk, false);
assert.ok(noBucket.couponReason.indexOf("四人桶") >= 0);
const gift = quote({ items: [{ id: "solo", price: 10.99, num: 1 }], coupon: c3, weekday: 2 });
assert.strictEqual(gift.couponOk, true);
assert.strictEqual(gift.off, 0);
assert.strictEqual(gift.gift, "多酱两包");
const small = quote({ items: [{ id: "x", price: 20, num: 1 }], coupon: c4, weekday: 2 });
assert.strictEqual(small.couponOk, false);
const big = quote({ items: [{ id: "x", price: 25, num: 1 }], coupon: c4, weekday: 2 });
assert.strictEqual(big.off, 3);
assert.strictEqual(big.pay, 22);
const rows = coupons.annotate([c2], { subtotal: 3, items: [], weekday: 1 });
assert.strictEqual(rows[0].usable, false);
console.log("smoke ok");
