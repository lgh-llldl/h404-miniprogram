/** 建议名；左栏活动分类置顶，对标肯德基+「疯狂星期四」分类位 */
const categories = [
  {
    id: "wed",
    name: "崩溃星期三",
    foods: [
      { id: "bucket-4", name: "崩溃四人桶（建议名）", desc: "鸡柳 · 炸鸡 · 薯条 · 土豆", price: 39.9, tag: "V我39.9" },
      { id: "couple", name: "对对盒（建议名）", desc: "炸鸡 + 土豆", price: 25.9, tag: "双人" }
    ]
  },
  {
    id: "hot",
    name: "人气热卖",
    foods: [
      { id: "bucket-4", name: "崩溃四人桶（建议名）", desc: "寝室局首选", price: 39.9, tag: "热卖" },
      { id: "solo", name: "独行盒（建议名）", desc: "单人份炸物", price: 10.99, tag: "一人食" }
    ]
  },
  {
    id: "addon",
    name: "加购",
    foods: [
      { id: "confess", name: "表白加购（建议名）", desc: "可送到任意宿舍床位", price: 1.99, tag: "1.99" }
    ]
  }
];
module.exports = { categories };
