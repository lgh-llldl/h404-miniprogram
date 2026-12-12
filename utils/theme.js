/**
 * H404 visual tokens and home information-architecture copy.
 * Original dorm palette and geometry. No restaurant wordmarks or characters.
 */
const taste = require("./taste");

const cssVars = {
  red: "#e10613",
  "red-deep": "#9d0812",
  "red-hot": "#e10600",
  "red-soft": "#fff1ec",
  cream: "#fff6f2",
  blush: "#ffe4dc",
  "cream-deep": "#ffe4dc",
  "cream-top": "#fffdfb",
  "cream-wash": "#fff1ec",
  promo: "#2a1214",
  "promo-2": "#6e1520",
  "promo-ink": "#fff6f1",
  "promo-soft": "#3a1014",
  "promo-mid": "#6e1520",
  warm: "#c4512a",
  "muted-warm": "#8d6f68",
  gold: "#f0b429",
  "gold-bright": "#ffd56a",
  "gold-sheen": "#ffe08a",
  "gold-line": "#ffe1c4",
  "gold-deep": "#8a5a12",
  ink: "#111111",
  yellow: "#ffd400",
  bg: "#f5f5f5",
  muted: "#888888",
  card: "#ffffff",
  line: "#f0e2dc",
  sheet: "#fff6f2",
  "on-red": "#ffffff",
  "on-promo": "#fff6f1",
  "on-gold": "#2a1214",
  "on-ink": "#ffffff",
  "on-yellow": "#111111",
  "radius-xs": "8rpx",
  "radius-sm": "12rpx",
  "radius-md": "16rpx",
  "radius-lg": "24rpx",
  "radius-xl": "32rpx",
  "radius-pill": "999rpx",
  "radius-sheet": "28rpx",
  radius: "16rpx",
  "shadow-card": "0 8rpx 24rpx rgba(26, 20, 18, 0.06)",
  "shadow-raised": "0 12rpx 32rpx rgba(26, 20, 18, 0.12)",
  "shadow-promo": "0 16rpx 40rpx rgba(26, 20, 18, 0.28)",
  "shadow-gold": "0 8rpx 20rpx rgba(200, 150, 62, 0.32)",
  "shadow-sheet": "0 -12rpx 40rpx rgba(26, 20, 18, 0.18)",
  "space-xs": "8rpx",
  "space-sm": "12rpx",
  "space-md": "16rpx",
  "space-lg": "24rpx",
  "space-xl": "32rpx",
  "size-caption": "22rpx",
  "size-body": "28rpx",
  "size-sub": "32rpx",
  "size-title": "36rpx",
  "size-display": "44rpx",
  "leading-tight": "1.25",
  "leading-body": "1.5",
  "grad-promo": "linear-gradient(145deg, #2a1214 0%, #6e1520 58%, #9d0812 100%)",
  "grad-cream": "linear-gradient(180deg, #fffdfb 0%, #fff6f2 100%)",
  "grad-gold": "linear-gradient(120deg, #ffe08a 0%, #f0b429 48%, #8a5a12 100%)",
  "grad-red": "linear-gradient(135deg, #e10613 0%, #9d0812 100%)",
  "grad-night": "linear-gradient(160deg, #2a1214 0%, #3a1014 100%)"
};

const colors = {
  red: cssVars.red,
  redDeep: cssVars["red-deep"],
  redHot: cssVars["red-hot"],
  redSoft: cssVars["red-soft"],
  cream: cssVars.cream,
  blush: cssVars.blush,
  creamDeep: cssVars["cream-deep"],
  creamTop: cssVars["cream-top"],
  creamWash: cssVars["cream-wash"],
  promo: cssVars.promo,
  promo2: cssVars["promo-2"],
  promoInk: cssVars["promo-ink"],
  promoSoft: cssVars["promo-soft"],
  promoMid: cssVars["promo-mid"],
  warm: cssVars.warm,
  gold: cssVars.gold,
  goldBright: cssVars["gold-bright"],
  goldSheen: cssVars["gold-sheen"],
  goldLine: cssVars["gold-line"],
  goldDeep: cssVars["gold-deep"],
  ink: cssVars.ink,
  yellow: cssVars.yellow,
  bg: cssVars.bg,
  muted: cssVars.muted,
  card: cssVars.card,
  onRed: cssVars["on-red"],
  onPromo: cssVars["on-promo"],
  onGold: cssVars["on-gold"]
};

const radii = {
  xs: cssVars["radius-xs"],
  sm: cssVars["radius-sm"],
  md: cssVars["radius-md"],
  lg: cssVars["radius-lg"],
  xl: cssVars["radius-xl"],
  pill: cssVars["radius-pill"],
  sheet: cssVars["radius-sheet"]
};

const shadows = {
  card: cssVars["shadow-card"],
  raised: cssVars["shadow-raised"],
  promo: cssVars["shadow-promo"],
  gold: cssVars["shadow-gold"],
  sheet: cssVars["shadow-sheet"]
};

const typeScale = {
  caption: { size: cssVars["size-caption"], leading: Number(cssVars["leading-body"]) },
  body: { size: cssVars["size-body"], leading: Number(cssVars["leading-body"]) },
  sub: { size: cssVars["size-sub"], leading: Number(cssVars["leading-tight"]) },
  title: { size: cssVars["size-title"], leading: Number(cssVars["leading-tight"]) },
  display: { size: cssVars["size-display"], leading: Number(cssVars["leading-tight"]) }
};

const gradients = [
  { id: "promo", css: cssVars["grad-promo"] },
  { id: "cream", css: cssVars["grad-cream"] },
  { id: "gold", css: cssVars["grad-gold"] },
  { id: "red", css: cssVars["grad-red"] },
  { id: "night", css: cssVars["grad-night"] }
];

const decors = [
  { id: "lantern", label: "纸灯", note: "两枚圆叠成灯笼，没有脸、没有帽子" },
  { id: "seal", label: "封口贴", note: "圆角方印加一个色点，不是徽标" },
  { id: "window", label: "宿舍窗", note: "四格窗线" },
  { id: "stripe", label: "斜纹", note: "奶油底上的斜色带" },
  { id: "arc", label: "弧面", note: "被裁切的圆，没有文字" }
];

const patterns = [
  { id: "hero", classes: ["h404-hero", "h404-hero-slide", "h404-hero-tag", "h404-hero-title", "h404-hero-sub"] },
  { id: "chips", classes: ["h404-chips", "h404-chips-row", "h404-chip", "h404-chip-mark"] },
  { id: "modes", classes: ["h404-modes", "h404-mode", "h404-mode-mark"] },
  { id: "features", classes: ["h404-features", "h404-feature", "h404-feature-circle"] },
  { id: "member", classes: ["h404-member", "h404-member-action"] },
  { id: "promo", classes: ["h404-promo", "h404-promo-tag", "h404-promo-title"] },
  { id: "product", classes: ["h404-product", "h404-product-pic", "h404-product-price"] }
];

const BLOCKED_HEX = ["#E4002B", "#F40027", "#E4002D"];
const BANNED = /肯德基|KFC|kfc|Colonel|colonel|桑德斯/;

function cssDecl(name) {
  return "--h404-" + name + ": " + cssVars[name] + ";";
}

function gradientCss(id) {
  const found = gradients.find((item) => item.id === id);
  return found ? found.css : cssVars["grad-night"];
}

function decorById(id) {
  return decors.find((item) => item.id === id) || null;
}

function decorAt(index) {
  const n = decors.length;
  const i = Number(index) || 0;
  return decors[((i % n) + n) % n];
}

function homeSlots() {
  return {
    // In-page swiper on 首页. The page shell itself does not slide left/right.
    swipe: true,
    nav: ["H404", taste.hook, "夜修补给"],
    fulfill: ["点餐到床", "当面交", "床位码"],
    features: ["抽奖", "寝室拼单", "星期三", "分装保脆"],
    member: "绑定床位，热食交到手",
    promoKicker: "产品广告",
    promoTitle: "崩溃四人桶回归",
    motion: ["drift", "approach"]
  };
}

function menuBanners() {
  return [
    {
      id: "wed",
      tone: "promo",
      decor: "lantern",
      tag: "周三",
      title: taste.hook,
      sub: "四人桶 39.9 · " + taste.delivery
    },
    {
      id: "pack",
      tone: "red",
      decor: "seal",
      tag: "分装",
      title: taste.pack,
      sub: "热食到床 · 封口贴防丢"
    },
    {
      id: "plus",
      tone: "night",
      decor: "stripe",
      tag: "加购",
      title: "表白加购 1.99",
      sub: "可送到任意宿舍床位 · " + taste.priceHook
    }
  ];
}

function themeBlob() {
  return JSON.stringify({
    cssVars,
    decors,
    patterns,
    gradients,
    home: homeSlots(),
    banners: menuBanners()
  });
}

module.exports = {
  cssVars,
  colors,
  radii,
  shadows,
  typeScale,
  gradients,
  decors,
  patterns,
  BLOCKED_HEX,
  BANNED,
  cssDecl,
  gradientCss,
  decorById,
  decorAt,
  homeSlots,
  menuBanners,
  themeBlob
};
