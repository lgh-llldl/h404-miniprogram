// This worktree is a design preview. No V2 artwork or substitute SKU is approved for release.
const base = "/assets/home/v2/";
const cardSrc = "/assets/home/promo-food.jpg";
const popSrc = "/assets/home/promo-chicken-pop.png";

const promos = [
  { key: "bacon", title: "美式淋酱薯条", cardSrc: base + "bacon-fries.jpg", focus: [66, 52], foodId: "fries-l" },
  { key: "burger", title: "香脆鸡腿堡", cardSrc: base + "chicken-burger.jpg", focus: [70, 50], foodId: null },
  { key: "golden", title: "金黄脆薯条", cardSrc: base + "golden-fries.jpg", focus: [64, 56], foodId: "fries-l" },
  { key: "crispy", title: "酱香脆脆鸡", cardSrc: base + "crispy-chicken.jpg", focus: [74, 50], foodId: "nuggets" },
  { key: "meat", title: "美式淋酱薯条", cardSrc: base + "meat-fries.jpg", focus: [62, 54], foodId: "fries-l" }
];

// Both poses use the same 432 x 330 design coordinates, even for a downsampled preview.
const pose = {
  scale: 1,
  handsSrc: base + "hands.png",
  anchors: { left: [143, 318], right: [269, 318] },
  handsRect: [114, 290, 184, 40]
};
const characters = [
  Object.assign({}, pose, { id: "orange", name: "橘发搭档", src: base + "orange.png" }),
  Object.assign({}, pose, { id: "blue", name: "蓝发搭档", src: base + "blue-placeholder.png", placeholder: true })
];

module.exports = {
  preview: true,
  switchMode: "off",
  promos,
  characters,
  ad: { enabled: true, src: base + "sauces.jpg", label: "BBQ蜜芥风味酱，粉柚胡椒风味酱" },
  cardSrc, popSrc,
  original: { key: "original", title: "酱香脆脆鸡", cardSrc, popSrc, focus: [50, 50], foodId: "nuggets" }
};
