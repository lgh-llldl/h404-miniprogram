// This worktree is a design preview. No V2 artwork or substitute SKU is approved for release.
const base = "/assets/home/v2/";
const cardSrc = "/assets/home/promo-food.jpg";
const popSrc = "/assets/home/promo-chicken-pop.png";

const promos = [
  { key: "bacon", title: "美式淋酱薯条", cardSrc: base + "bacon-fries.jpg", focus: [66, 52], foodId: "fries-l" },
  { key: "cheese-noodles", title: "芝士火鸡面薯条盒", cardSrc: base + "cheese-noodles.jpg", focus: [50, 50], foodId: null, menuCat: "hot" },
  { key: "golden", title: "金黄脆薯条", cardSrc: base + "golden-fries.jpg", focus: [64, 56], foodId: "fries-l" },
  { key: "crispy", title: "酱香脆脆鸡", cardSrc: base + "crispy-chicken.jpg", focus: [74, 50], foodId: "nuggets" },
  { key: "meat", title: "美式淋酱薯条", cardSrc: base + "meat-fries.jpg", focus: [62, 54], foodId: "fries-l" }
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
  ad: { enabled: true, src: base + "sauces.jpg", label: "BBQ蜜芥风味酱，粉柚胡椒风味酱" },
  cardSrc, popSrc,
  original: { key: "original", title: "酱香脆脆鸡", cardSrc, popSrc, focus: [50, 50], foodId: "nuggets" }
};
