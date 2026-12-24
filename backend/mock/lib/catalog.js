"use strict";

const path = require("path");
const { yuanToFen } = require("./money");

const ROOT = path.resolve(__dirname, "../../..");
const menu = require(path.join(ROOT, "data/menu.js"));
const store = require(path.join(ROOT, "pages/store/catalog.js"));

const MERCHANTS = {
  mer_hot_a: { merchantId: "mer_hot_a", name: "热食档口 A（测试）", channel: "hot_food", acceptMode: "auto" },
  mer_hot_b: { merchantId: "mer_hot_b", name: "热食档口 B（测试）", channel: "hot_food", acceptMode: "auto" },
  mer_conv: { merchantId: "mer_conv", name: "小卖部（测试）", channel: "convenience", acceptMode: "auto" }
};

function sku( partial ) {
  return Object.assign({
    status: "on_sale",
    specLabel: "",
    fixture: false
  }, partial);
}

function loadCatalog() {
  const products = [];
  const seen = new Set();

  function addHot(food, merchantId, categoryId, categoryName) {
    if (!food || !food.id || seen.has(food.id)) return;
    seen.add(food.id);
    products.push(sku({
      skuId: food.id,
      productId: food.id,
      merchantId,
      channel: "hot_food",
      categoryId,
      categoryName,
      name: food.name,
      desc: food.desc || "",
      imageRef: food.image || menu.foodImage(food.id),
      salePriceFen: yuanToFen(food.price),
      source: "data/menu.js"
    }));
  }

  menu.takeoutFoods.forEach((food, index) => {
    addHot(food, index % 2 === 0 ? "mer_hot_a" : "mer_hot_b", "hot", "爆款推荐");
  });
  addHot(menu.findFood("hot-suanmeitang"), "mer_hot_a", "iced", "冰镇饮料");
  menu.categories.forEach((category) => {
    category.foods.forEach((food) => addHot(food, "mer_hot_a", category.id, category.name));
  });

  store.foods.forEach((food) => {
    const prices = food.cents && food.cents.length ? food.cents : [yuanToFen(food.price)];
    prices.forEach((cents, index) => {
      const spec = food.sizes && food.sizes[index] ? food.sizes[index] : "";
      const skuId = spec ? food.id + "::" + spec : food.id;
      products.push(sku({
        skuId,
        productId: food.id,
        merchantId: "mer_conv",
        channel: "convenience",
        categoryId: "store-" + food.category,
        categoryName: store.tabs[food.category] || "小卖部",
        name: food.name,
        desc: food.desc || "",
        imageRef: food.image,
        specLabel: spec,
        salePriceFen: cents,
        source: "pages/store/catalog.js"
      }));
    });
  });

  const fixtures = [
    sku({ skuId: "sku_hot_test_1499", productId: "sku_hot_test_1499", merchantId: "mer_hot_a", channel: "hot_food", categoryId: "fixture", categoryName: "隔离测试", name: "热食测试 14.99", salePriceFen: 1499, fixture: true, source: "mock-fixture" }),
    sku({ skuId: "sku_hot_test_1500", productId: "sku_hot_test_1500", merchantId: "mer_hot_a", channel: "hot_food", categoryId: "fixture", categoryName: "隔离测试", name: "热食测试 15.00", salePriceFen: 1500, fixture: true, source: "mock-fixture" }),
    sku({ skuId: "sku_hot_a_800", productId: "sku_hot_a_800", merchantId: "mer_hot_a", channel: "hot_food", categoryId: "fixture", categoryName: "隔离测试", name: "跨店测试 A 8.00", salePriceFen: 800, fixture: true, source: "mock-fixture" }),
    sku({ skuId: "sku_hot_b_800", productId: "sku_hot_b_800", merchantId: "mer_hot_b", channel: "hot_food", categoryId: "fixture", categoryName: "隔离测试", name: "跨店测试 B 8.00", salePriceFen: 800, fixture: true, source: "mock-fixture" }),
    sku({ skuId: "sku_conv_test_749", productId: "sku_conv_test_749", merchantId: "mer_conv", channel: "convenience", categoryId: "fixture", categoryName: "隔离测试", name: "小卖部测试 7.49", salePriceFen: 749, fixture: true, source: "mock-fixture" }),
    sku({ skuId: "sku_conv_test_750", productId: "sku_conv_test_750", merchantId: "mer_conv", channel: "convenience", categoryId: "fixture", categoryName: "隔离测试", name: "小卖部测试 7.50", salePriceFen: 750, fixture: true, source: "mock-fixture" })
  ];

  const skus = products.concat(fixtures);
  const byId = new Map(skus.map((item) => [item.skuId, item]));
  return { merchants: MERCHANTS, skus, byId, menuSource: "data/menu.js" };
}

module.exports = { loadCatalog, MERCHANTS };
