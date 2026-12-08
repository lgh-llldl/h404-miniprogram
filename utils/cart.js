function calcTotal(list) {
  return list.reduce((sum, item) => sum + item.price * item.num, 0);
}

function upsert(list, food) {
  const idx = list.findIndex((x) => x.id === food.id);
  if (idx >= 0) {
    list[idx].num += 1;
  } else {
    list.push({ id: food.id, name: food.name, price: food.price, num: 1 });
  }
  return list;
}

module.exports = { calcTotal, upsert };
