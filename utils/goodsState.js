/** Goods detail when the id is missing or not on the menu. */

function describeGoods(food) {
  if (!food || !food.id) {
    return {
      ok: false,
      title: "这道餐不在菜单里",
      sub: "链接可能旧了，回菜单再选。当面交到床，不进柜。"
    };
  }
  return {
    ok: true,
    title: food.name || "",
    priceText: Number(food.price || 0).toFixed(2)
  };
}

module.exports = { describeGoods };
