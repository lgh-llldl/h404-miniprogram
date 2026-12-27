const tabs = ["本周推荐", "休闲零食", "方便速食", "冰镇饮料"];

function product(key, category, name, desc, tag, cents, badge = "", flavors = []) {
  return {
    id: "shop-" + key, image: "/pages/store/" + key + ".jpg",
    category, name, desc, tag, cents, badge, flavors, price: cents / 100
  };
}

const foods = [
  product("01-coca-cola-sugar", 3, "可口可乐（有糖）500ml", "经典原味 · 气泡十足", "经典必点", 250, "推荐"),
  product("02-coca-cola-zero", 3, "可口可乐（无糖）500ml", "零糖零卡 · 畅爽痛快", "冰镇无糖", 250, "推荐"),
  product("03-lays-chips", 1, "乐事薯片（30g）", "经典双味 · 酥脆卡滋", "追剧搭子", 300, "推荐",
    ["番茄味", "黄瓜味"]),
  product("04-konjac-shuang", 1, "魔芋爽", "Q弹爽脆 · 香辣过瘾", "解馋热卖", 100, "",
    ["香辣味", "酸辣味", "麻辣味", "麻酱味"]),
  product("05-qiehuang-noodles", 2, "茄皇方便面", "阳光番茄 · 酸甜浓郁", "浓汤番茄", 400, "推荐",
    ["番茄鸡蛋面", "番茄牛肉面"]),
  product("06-tongyi-noodles", 2, "统一方便面（袋装，配碗）", "红烧 / 香辣 / 老坛酸菜", "熬夜救星", 350, "",
    ["红烧牛肉面", "香辣牛肉面", "老坛酸菜牛肉面"]),
  product("07-shuanghui-sausage", 2, "双汇火腿肠 35g", "泡面绝配 · 弹嫩解馋", "泡面伴侣", 120),
  product("08-yigencong", 1, "一根葱", "香葱酥脆 · 校园经典", "童年回忆", 100),
  product("09-mimi-shrimp", 1, "咪咪虾条", "经典咸香 · 越嚼越香", "童年回忆", 100)
];

function variant(food, flavor = 0) {
  const packs = food.flavors.length ? [food.flavors[flavor]] : [];
  return {
    id: food.id, name: food.name, packs, price: food.price,
    cartKey: [food.id, ...packs].join("::")
  };
}

module.exports = { tabs, foods, variant };
