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
    const specs = food.flavors.length ? food.flavors : [""];
    specs.forEach((spec, index) => {
      const skuId = store.variant(food, index).cartKey;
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
        salePriceFen: food.cents,
        source: "pages/store/catalog.js"
      }));
    });
  });

  // Existing API clients and contract tests still use the size-based store IDs.
  const fixtures = [
    ...[
      ["cola", "可口可乐 500ml", 250],
      ["chips", "乐事薯片", 300, "40g"], ["chips", "乐事薯片", 400, "70g"],
      ["konjac", "魔芋爽", 100], ["sausage", "双汇王中王香肠", 120],
      ["noodles", "康师傅泡面", 400, "普通桶"], ["noodles", "康师傅泡面", 500, "Big桶"],
      ["tea", "康师傅冰红茶 500ml", 300]
    ].map(([key, name, salePriceFen, specLabel = ""]) => sku({
      skuId: "shop-" + key + (specLabel ? "::" + specLabel : ""), productId: "shop-" + key,
      merchantId: "mer_conv", channel: "convenience", categoryId: "fixture", categoryName: "隔离测试",
      name, salePriceFen, specLabel, fixture: true, source: "mock-fixture"
    })),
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
