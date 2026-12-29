const MAX_QTY = 99;

function finiteNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isStoreLine(item) {
  return String(item.id).startsWith("shop-");
}

function storeOnly(list) {
  return list.length > 0 && list.every(isStoreLine);
}

// Orders carry the full SKU. Cart counts and noodle eligibility use the product ID.
function storeVariant(skuId, spec) {
  const [id, suffix] = skuId.split("::");
  const flavor = suffix || spec;
  const packs = flavor ? [flavor] : [];
  return { id, packs, cartKey: [id, ...packs].join("::") };
}

function calcTotal(list) {
  if ((list || []).some(isStoreLine)) {
    return list.reduce((sum, item) =>
      sum + Math.round(finiteNum(item.price) * 100) * finiteNum(item.num), 0) / 100;
  }
  return (list || []).reduce((sum, item) => {
    const price = finiteNum(item.price);
    const num = finiteNum(item.num);
    if (price == null || num == null) return sum;
    return sum + price * num;
  }, 0);
}

function calcCount(list) {
  return (list || []).reduce((n, item) => {
    const num = finiteNum(item.num);
    return n + (num == null ? 0 : num);
  }, 0);
}

function upsert(list, food) {
  const key = food.cartKey || food.id;
  const idx = list.findIndex((x) => (x.cartKey || x.id) === key);
  const addRaw = finiteNum(food.num);
  const add = addRaw != null && addRaw > 0 ? addRaw : 1;
  if (idx >= 0) {
    const have = finiteNum(list[idx].num);
    list[idx].num = Math.min(MAX_QTY, (have == null ? 0 : have) + add);
  } else {
    list.push({
      id: food.id,
      cartKey: key,
      name: food.name,
      price: Number(food.price),
      num: Math.min(MAX_QTY, add),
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
  const d = finiteNum(delta);
  if (d == null || d === 0) return list;
  const current = finiteNum(list[idx].num);
  if (current == null) {
    list.splice(idx, 1);
    return list;
  }
  const next = current + d;
  if (next <= 0) list.splice(idx, 1);
  else list[idx].num = next > MAX_QTY ? MAX_QTY : next;
  return list;
}

function cloneLines(items) {
  return (items || []).map((item) => {
    const copy = Object.assign({}, item);
    if (Array.isArray(item.packs)) copy.packs = item.packs.slice();
    return copy;
  });
}

function qtyOf(list, id) {
  return list.filter((x) => x.id === id).reduce((n, x) => n + x.num, 0);
}

module.exports = { isStoreLine, storeOnly, storeVariant, MAX_QTY, calcTotal, calcCount, upsert, changeQty, qtyOf, cloneLines };
