function calcTotal(list) {
  return list.reduce((sum, item) => sum + Number(item.price) * Number(item.num), 0);
}

function calcCount(list) {
  return list.reduce((n, item) => n + Number(item.num), 0);
}

function upsert(list, food) {
  const key = food.cartKey || food.id;
  const idx = list.findIndex((x) => (x.cartKey || x.id) === key);
  if (idx >= 0) {
    list[idx].num += food.num || 1;
  } else {
    list.push({
      id: food.id,
      cartKey: key,
      name: food.name,
      price: Number(food.price),
      num: food.num || 1,
      emoji: food.emoji || "",
      packs: food.packs || [],
      note: food.note || ""
    });
  }
  return list;
}

function changeQty(list, cartKeyOrId, delta) {
  const idx = list.findIndex((x) => (x.cartKey || x.id) === cartKeyOrId);
  if (idx < 0) return list;
  list[idx].num += Number(delta);
  if (list[idx].num <= 0) list.splice(idx, 1);
  return list;
}

function qtyOf(list, id) {
  return list.filter((x) => x.id === id).reduce((n, x) => n + x.num, 0);
}

module.exports = { calcTotal, calcCount, upsert, changeQty, qtyOf };
