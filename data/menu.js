/** H404 宿舍专送菜单（建议名；无第三方商标） */
const categories = [
  {
    id: "wed",
    name: "崩溃星期三",
    navEmoji: "💥",
    foods: [
      {
        id: "bucket-4",
        name: "崩溃四人桶",
        desc: "鸡柳·炸鸡·薯条·土豆 · 寝室局首选",
        price: 39.9,
        tag: "V我39.9",
        emoji: "🪣",
        packHint: "酱/薯条分装保脆",
        serves: 4
      },
      {
        id: "couple",
        name: "对对盒",
        desc: "炸鸡 + 土豆 · 双人份",
        price: 25.9,
        tag: "双人",
        emoji: "🍱",
        packHint: "酱分装",
        serves: 2
      },
      {
        id: "wed-solo",
        name: "星期三单人崩溃",
        desc: "周三限定小份 · 先尝为敬",
        price: 15.9,
        tag: "周三",
        emoji: "🔥",
        packHint: "薯条分装保脆",
        serves: 1
      }
    ]
  },
  {
    id: "hot",
    name: "人气热卖",
    navEmoji: "🔥",
    foods: [
      {
        id: "bucket-4",
        name: "崩溃四人桶",
        desc: "寝室局首选",
        price: 39.9,
        tag: "热卖",
        emoji: "🪣",
        packHint: "酱/薯条分装保脆",
        serves: 4
      },
      {
        id: "solo",
        name: "独行盒",
        desc: "单人份炸物 · 夜修续命",
        price: 10.99,
        tag: "一人食",
        emoji: "🍗",
        packHint: "酱分装",
        serves: 1
      },
      {
        id: "wedges",
        name: "脆薯角",
        desc: "分装保脆 · 配酱",
        price: 9.9,
        tag: "分装",
        emoji: "🔶",
        packHint: "默认分装保脆",
        serves: 1
      },
      {
        id: "fries-l",
        name: "大份薯条",
        desc: "独立分装 · 到床仍脆",
        price: 8.9,
        tag: "分装",
        emoji: "🍟",
        packHint: "默认分装保脆",
        serves: 1
      },
      {
        id: "nuggets",
        name: "鸡块六只",
        desc: "配酱两包 · 分装",
        price: 12.9,
        tag: "加购友好",
        emoji: "🟨",
        packHint: "酱分装",
        serves: 1
      }
    ]
  },
  {
    id: "combo",
    name: "寝室拼单",
    navEmoji: "🛏️",
    foods: [
      {
        id: "floor-party",
        name: "楼层派对桶",
        desc: "约 6–8 人 · 需楼长确认上楼",
        price: 69.9,
        tag: "拼单",
        emoji: "🎉",
        packHint: "分装+当面交",
        serves: 6
      },
      {
        id: "night-fix",
        name: "夜修补给包",
        desc: "炸物+薯条 · 21:00 后可点",
        price: 19.9,
        tag: "夜宵",
        emoji: "🌙",
        packHint: "薯条分装保脆",
        serves: 1
      }
    ]
  },
  {
    id: "addon",
    name: "加购",
    navEmoji: "➕",
    foods: [
      {
        id: "confess",
        name: "表白加购",
        desc: "可送到任意宿舍床位 · 附纸条备注",
        price: 1.99,
        tag: "1.99",
        emoji: "💌",
        packHint: "当面交",
        serves: 1
      },
      {
        id: "sauce-extra",
        name: "多酱两包",
        desc: "独立袋装 · 不渗油",
        price: 1.0,
        tag: "分装",
        emoji: "🫙",
        packHint: "分装",
        serves: 1
      },
      {
        id: "drink-tea",
        name: "冰红茶",
        desc: "听装 · 冷热分袋",
        price: 3.0,
        tag: "分袋",
        emoji: "🧋",
        packHint: "冷热分袋",
        serves: 1
      },
      {
        id: "drink-cola",
        name: "冰可乐",
        desc: "听装 · 与热食分袋",
        price: 3.5,
        tag: "分袋",
        emoji: "🥤",
        packHint: "冷热分袋",
        serves: 1
      }
    ]
  }
];

const takeoutFoods = [
  { id: "cheese-fire-noodle-box", name: "芝士火鸡面薯条盒", tag: "热销榜第1名", desc: "浓郁拉丝芝士 × 爆辣火鸡面 × 酥脆鸡柳薯条", price: 16.9, originalPrice: 18.9 },
  { id: "vegan-set", name: "纯素套餐", tag: "轻食首选", desc: "香酥薯条 × 脆皮豆腐 × 鲜蔬拼盘", price: 9.9, suffix: "起" },
  { id: "chaoshan-meat-roll-rice", name: "潮汕肉卷盖饭", tag: "人气必点", desc: "香煎潮汕肉卷 × 爽脆时令蔬菜", price: 13.9, suffix: "起" },
  { id: "fried-chicken-feast", name: "什么都有炸鸡套餐", tag: "多人分享", desc: "炸鸡全家福 × 可选多种风味", price: 33.9, suffix: "起", serves: 2 },
  { id: "pork-trotter-rice", name: "猪脚饭", tag: "饱腹首选", desc: "软糯卤猪脚 × 卤蛋 × 鲜蔬米饭", price: 15 },
  { id: "double-rice-combo", name: "双人拼饭", tag: "寝室双人餐", desc: "双拼大份肉饭 × 寝室解馋必备", price: 28, serves: 2 },
  { id: "braised-blind-box", name: "盲盒套餐（卤味盲盒）", tag: "惊喜盲盒", desc: "随机招牌卤味 × 麻辣鲜香", price: 9.9 }
].map(food => ({ ...food, image: "/assets/menu/" + food.id + ".jpg" }));

const [noodles, vegan, roll, chicken, pork, combo] = takeoutFoods;
const plum = {
  id: "hot-suanmeitang", name: "冰镇酸梅汤", desc: "桂花清香 × 酸甜清爽",
  tag: "冰镇解腻", price: 2.5, image: "/pages/menu/suanmeitang.png", single: true
};
function uniqueFoods(foods) {
  const byId = new Map();
  foods.forEach(food => {
    if (!byId.has(food.id)) byId.set(food.id, food);
  });
  return Array.from(byId.values());
}

const hotFoods = uniqueFoods([...takeoutFoods, plum]);
const takeoutMenu = [
  { id: "hot", name: "爆款推荐", foods: takeoutFoods },
  { id: "late", name: "深夜单人盒", foods: [noodles, vegan] },
  { id: "rice", name: "超值正餐饭", foods: [roll, pork] },
  { id: "group", name: "多人拼饭", foods: [chicken, combo] },
  { id: "light", name: "轻食素食", foods: [vegan] },
  { id: "iced", name: "冰镇饮料", foods: [plum] }
].map(section => ({ ...section, foods: uniqueFoods(section.foods) }));

const packagingOptions = [
  { id: "face", label: "当面交 · 不进柜", default: true },
  { id: "sauce", label: "酱料分装", default: true },
  { id: "fries", label: "薯条分装保脆", default: true },
  { id: "seal", label: "盒盖封口贴", default: true }
];

function findFood(id) {
  for (const c of categories) {
    const f = c.foods.find((x) => x.id === id);
    if (f) return f;
  }
  if (id === plum.id) return plum;
  return takeoutFoods.find(food => food.id === id) || null;
}

function foodImage(id) {
  if (id === plum.id) return plum.image;
  const food = takeoutFoods.find(item => item.id === id);
  if (food) return food.image;
  return "/assets/foods/" + id + ".png";
}

module.exports = { categories, hotFoods, takeoutMenu, takeoutFoods, packagingOptions, findFood, foodImage };

