// This worktree is a design preview. No V2 artwork or substitute SKU is approved for release.
const base = "/assets/home/v2/";
const cardSrc = "/assets/home/promo-food.jpg";
const popSrc = "/assets/home/promo-chicken-pop.png";

const promos = [
  { key: "cheese-noodles", title: "芝士火鸡面薯条盒", cardSrc: base + "cheese-noodles.jpg", focus: [50, 50], foodId: "cheese-fire-noodle-box" },
  { key: "vegan-set", title: "纯素套餐", cardSrc: base + "vegan-set.jpg", focus: [50, 50], foodId: "vegan-set" },
  { key: "chaoshan-meat-roll-rice", title: "潮汕肉卷盖饭", cardSrc: base + "chaoshan-meat-roll-rice.jpg", focus: [50, 50], foodId: "chaoshan-meat-roll-rice" },
  { key: "fried-chicken-feast", title: "什么都有炸鸡套餐", cardSrc: base + "fried-chicken-feast.jpg", focus: [50, 50], foodId: "fried-chicken-feast" },
  { key: "pork-trotter-rice", title: "猪脚饭", cardSrc: base + "pork-trotter-rice.jpg", focus: [50, 50], foodId: "pork-trotter-rice" },
  { key: "double-rice-combo", title: "双人拼饭", cardSrc: base + "double-rice-combo.jpg", focus: [50, 50], foodId: "double-rice-combo" },
  { key: "braised-blind-box", title: "盲盒套餐（卤味盲盒）", cardSrc: base + "braised-blind-box.jpg", focus: [50, 50], foodId: "braised-blind-box" }
];

// Every character is drawn on the same 496 x 400 canvas whose pixel (32, 40) is the old
// 432 x 330 design origin, so the 432 x 330 content keeps its place and hair above/beside
// that box is kept. Body and front (paws and hair crossing the food card) share the canvas.
const canvas = { origin: [-32, -40], size: [496, 400] };
const pose = {
  scale: 1,
  anchors: { left: [143, 318], right: [269, 318] },
  canvasRect: [-32, -40, 496, 400]
};
// Tap order: cat -> blue maid -> orange maid -> dragon -> doubao -> cat.
const characters = [
  { id: "cat", name: "蓝紫双星猫耳搭档", file: "char-cat" },
  { id: "blue-maid", name: "蓝发女仆搭档", file: "char-blue-maid" },
  { id: "orange", name: "橘发搭档", file: "char-orange" },
  { id: "dragon", name: "白发龙角搭档", file: "char-dragon" },
  { id: "doubao", name: "棕短发搭档", file: "char-doubao" }
].map(c => Object.assign({}, pose, {
  id: c.id, name: c.name, src: base + c.file + ".png", handsSrc: base + c.file + "-front.png"
}));

module.exports = {
  preview: true,
  switchMode: "A",
  canvas,
  promos,
  characters,
  ad: { enabled: true, pairs: [
    ["fried-chicken-feast", "炸鸡套餐", "shop-01-coca-cola-sugar", "可口可乐", "有糖 · 500ml"],
    ["pork-trotter-rice", "猪脚饭", "shop-04-konjac-shuang", "魔芋爽", "四种口味"],
    ["cheese-noodles", "芝士火鸡面", "shop-03-lays-chips", "乐事薯片", "番茄 / 黄瓜"],
    ["chaoshan-meat-roll-rice", "潮汕肉卷饭", "shop-05-qiehuang-noodles", "茄皇方便面", "番茄浓汤"]
  ].map(([key,title,id,name,flavor]) => {
    const hot = promos.find(p => p.key === key);
    return { key, rows: [
      { id: hot.foodId, title, label: hot.title, src: hot.cardSrc, kind: "hot", tag: "热食直达" },
      { id, title: name, label: name + " " + flavor, src: base + id + ".jpg", kind: "shop", tag: "小卖部 · " + flavor }
    ] };
  }) },
  cardSrc, popSrc,
  original: { key: "original", title: "酱香脆脆鸡", cardSrc, popSrc, focus: [50, 50], foodId: "nuggets" }
};
