const tabs = ["本周推荐", "休闲零食", "方便速食", "冰镇饮料"];

function product(key, category, name, desc, tag, cents, badge = "", group = "", sizes = [], flavors = []) {
  return {
    id: "shop-" + key, image: "/pages/store/" + key + ".jpg",
    category, name, desc, tag, cents, badge, group, sizes, flavors,
    price: cents[0] / 100, suffix: group ? "起" : ""
  };
}

const foods = [
  product("cola", 3, "可口可乐 500ml", "冰镇畅饮 · 快乐肥宅水", "冰镇解渴", [250], "推荐"),
  product("chips", 1, "乐事薯片", "黄瓜味 / 番茄味", "40g ¥3 · 70g ¥4", [300, 400],
    "推荐", "重量", ["40g", "70g"], ["黄瓜味", "番茄味"]),
  product("konjac", 1, "魔芋爽", "Q弹爽滑 · 香辣过瘾", "追剧神器", [100]),
  product("sausage", 1, "双汇王中王香肠", "经典原味 · 肉质紧实弹牙", "泡面搭档", [120]),
  product("noodles", 2, "康师傅泡面", "红烧 / 酸菜 / 香辣牛肉面", "普通桶 ¥4 · Big桶 ¥5", [400, 500],
    "三种口味", "桶型", ["普通桶", "Big桶"], ["红烧牛肉面", "老坛酸菜牛肉面", "香辣牛肉面"]),
  product("tea", 3, "康师傅冰红茶 500ml", "冰力十足 · 酸甜清爽", "冰镇解腻", [300])
];

function variant(food, size = 0, flavor = 0) {
  const packs = food.group ? [food.sizes[size], food.flavors[flavor]] : [];
  return {
    id: food.id, name: food.name, packs, price: food.cents[size] / 100,
    cartKey: [food.id, ...packs].join("::")
  };
}

module.exports = { tabs, foods, variant };
