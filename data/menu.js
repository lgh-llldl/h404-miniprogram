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

const packagingOptions = [
  { id: "face", label: "当面交 · 不进柜", default: true },
  { id: "sauce", label: "酱料分装", default: true },
  { id: "fries", label: "薯条分装保脆", default: true },
  { id: "seal", label: "盒盖封口贴", default: true }
];

const extraKeywords = {
  "bucket-4": ["四人", "寝室", "桶"],
  wedges: ["土豆条", "薯角"],
  "fries-l": ["薯条"],
  "drink-cola": ["饮料", "可乐", "cola"],
  "drink-tea": ["饮料", "红茶", "茶"],
  "night-fix": ["夜宵", "夜修"],
  confess: ["表白", "纸条"],
  solo: ["单人", "一人"],
  "sauce-extra": ["蘸酱"],
  "floor-party": ["拼单"],
  couple: ["双人"],
  "wed-solo": ["小份"],
  nuggets: ["鸡块"]
};

categories.forEach((c) => {
  c.foods.forEach((f) => {
    f.keywords = extraKeywords[f.id] || [];
  });
});

function findFood(id) {
  for (const c of categories) {
    const f = c.foods.find((x) => x.id === id);
    if (f) return f;
  }
  return null;
}

function foodImage(id) {
  return "/assets/foods/" + id + ".png";
}

module.exports = { categories, packagingOptions, findFood, foodImage };

