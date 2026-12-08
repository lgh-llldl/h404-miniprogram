/**
 * H404 visual tokens and home information-architecture copy.
 * Original dorm palette and geometry. No restaurant wordmarks or characters.
 */
const taste = require("./taste");

const cssVars = {
  red: "#C23A3A",
  "red-deep": "#8E2A2A",
  "red-hot": "#D24B4B",
  "red-soft": "#F6DDD8",
  cream: "#FBF3E6",
  "cream-deep": "#F3E4C8",
  "cream-top": "#FFF9F1",
  "cream-wash": "#FFF7D6",
  promo: "#1A1412",
  "promo-soft": "#2C2420",
  "promo-mid": "#3A2422",
  gold: "#C8963E",
  "gold-bright": "#E3B34C",
  "gold-sheen": "#E8C56A",
  "gold-line": "#E4C98A",
  "gold-deep": "#8E6A2A",
  ink: "#111111",
  yellow: "#FFD400",
  bg: "#F5F5F5",
  muted: "#888888",
  card: "#FFFFFF",
  line: "#F0F0F0",
  sheet: "#FAFAFA",
  "on-red": "#FBF3E6",
  "on-promo": "#FBF3E6",
  "on-gold": "#1A1412",
  "on-ink": "#FFFFFF",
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
  "grad-promo": "linear-gradient(145deg, #1A1412 0%, #3A2422 58%, #8E2A2A 100%)",
  "grad-cream": "linear-gradient(180deg, #FFF9F1 0%, #F3E4C8 100%)",
  "grad-gold": "linear-gradient(120deg, #E8C56A 0%, #C8963E 48%, #8E6A2A 100%)",
  "grad-red": "linear-gradient(135deg, #D24B4B 0%, #8E2A2A 100%)",
  "grad-night": "linear-gradient(160deg, #1A1412 0%, #2C2420 100%)"
};

const colors = {
  red: cssVars.red,
  redDeep: cssVars["red-deep"],
  redHot: cssVars["red-hot"],
  redSoft: cssVars["red-soft"],
  cream: cssVars.cream,
  creamDeep: cssVars["cream-deep"],
  creamTop: cssVars["cream-top"],
  creamWash: cssVars["cream-wash"],
  promo: cssVars.promo,
  promoSoft: cssVars["promo-soft"],
  promoMid: cssVars["promo-mid"],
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

function homeModel(input) {
  const ctx = input || {};
  const open = ctx.shopOpen !== false;
  const bound = !!ctx.bound;
  const night = !!ctx.nightHint;
  const couponCount = Number(ctx.couponCount) || 0;
  const dormText = ctx.dormText || "";
  const hoursText = ctx.hoursText || "";
  const heroSlides = [
    {
      id: "wed",
      theme: "promo",
      decor: "lantern",
      tag: taste.hook,
      title: "V我39.9 四人桶",
      sub: "当面交 · 酱薯条分装保脆"
    },
    {
      id: "menu",
      theme: "red",
      decor: "window",
      tag: "到床",
      title: "不出门 · 热食到床",
      sub: "不进柜 · 封口贴防丢"
    },
    {
      id: "play",
      theme: "night",
      decor: "seal",
      tag: "轻玩法",
      title: "周三抽签 + 楼栋群",
      sub: "抽签攒券 · 真图发群"
    }
  ];
  const chips = [
    { id: "wed", mark: "周", label: "崩溃星期三" },
    { id: "confess", mark: "+", label: "表白加购" },
    { id: "coupons", mark: "券", label: "今日优惠" },
    { id: "pack", mark: "脆", label: "分装保脆" },
    { id: "play", mark: "玩", label: "轻玩法" }
  ];
  const modes = [
    { id: "face", mark: "交", title: "当面交到床位", sub: "核对床位码，递到手上", on: true },
    { id: "door", mark: "柜", title: "不进柜", sub: "不放快递柜，不挂门把手", on: false },
    { id: "crisp", mark: "脆", title: "酱和薯条分装", sub: "热食到床仍然脆", on: false }
  ];
  const features = [
    { id: "coupons", mark: "券", label: "领券", hint: couponCount > 0 ? "已领 " + couponCount : "" },
    { id: "member", mark: "床", label: "床位码", hint: bound ? "可出示" : "" },
    { id: "wed", mark: "周", label: "星期三", hint: "" },
    { id: "orders", mark: "再", label: "再来一单", hint: "" },
    { id: "play", mark: "玩", label: "轻玩法", hint: "" }
  ];
  const member = bound
    ? { title: "床位码可出示", sub: dormText || "已绑定床位", action: "出示" }
    : { title: "先绑定床位码", sub: "当面核对才交餐", action: "去绑定" };
  const promos = [
    {
      id: "wed",
      tone: "promo",
      decor: "stripe",
      tag: taste.priceHook,
      title: "盒盖超大码 · 扫码再崩溃",
      sub: "盖面/封口贴 · 真图真送到床位"
    },
    {
      id: "winter",
      tone: "soft",
      decor: "window",
      tag: "冬",
      title: "不出门 · 热食到床",
      sub: "当面交少被偷 · 不进快递柜"
    },
    {
      id: "play",
      tone: "promo",
      decor: "arc",
      tag: "社群",
      title: "加入楼栋群",
      sub: "按楼建群 · 每天最多 2 条"
    }
  ];
  if (night) {
    promos.splice(1, 0, {
      id: "night",
      tone: "red",
      decor: "lantern",
      tag: "夜宵",
      title: "夜修补给可点",
      sub: "热食到床 · 21:00 后"
    });
  }
  if (!open) {
    promos.unshift({
      id: "closed",
      tone: "soft",
      decor: "seal",
      tag: "打烊",
      title: "厨房打烊了",
      sub: hoursText || "10:00 起才能下单"
    });
  }
  return {
    heroSlides,
    chips,
    modes,
    features,
    member,
    promos,
    cta: open ? "开始点餐" : "先看看菜单"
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
    home: homeModel({ shopOpen: false, bound: true, nightHint: true, couponCount: 2, dormText: "1号楼", hoursText: "已打烊" }),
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
  homeModel,
  menuBanners,
  themeBlob
};
