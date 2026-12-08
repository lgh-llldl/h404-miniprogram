const assert = require("assert");
const { categories, findFood, packagingOptions, foodImage } = require("../data/menu");
const { calcTotal, calcCount, upsert, changeQty, qtyOf } = require("../utils/cart");
const { money, maskPhone } = require("../utils/format");

assert.ok(categories.length >= 4);
assert.strictEqual(findFood("bucket-4").price, 39.9);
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
const { dorms } = require("../data/dorms");
assert.strictEqual(dorms.length, 4);
const coupons = require("../data/coupons");
assert.ok(coupons.COUPONS.length >= 4);
assert.strictEqual(coupons.claimedCount(), 0);
assert.strictEqual(coupons.getSelected(), null);
console.log("smoke ok");
