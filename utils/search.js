/** Menu search used by the order page. Pure: no storage, no wx. */

const HOT_WORDS = ["四人桶", "脆薯", "夜宵", "表白", "可乐", "单人"];

function foodBlob(food, cat) {
  return [
    food && food.name,
    food && food.desc,
    food && food.tag,
    food && food.packHint,
    cat && cat.name,
    food && food.serves ? food.serves + "人" : "",
    food && food.price != null ? String(food.price) : "",
    ...((food && food.keywords) || [])
  ]
    .join("\n")
    .toLowerCase();
}

function countFoods(cats) {
  return (cats || []).reduce((n, c) => n + ((c.foods && c.foods.length) || 0), 0);
}

/**
 * Empty keyword returns a shallow copy of every category (duplicates kept).
 * A keyword hides foods that miss, and keeps only the first category hit per id
 * so 崩溃四人桶 does not show twice.
 */
function filterMenu(categories, keyword) {
  const q = String(keyword || "").trim().toLowerCase();
  const cloned = (categories || []).map((c) => ({
    ...c,
    foods: (c.foods || []).map((f) => ({ ...f }))
  }));
  if (!q) return cloned;
  const seen = {};
  return cloned
    .map((c) => ({
      ...c,
      foods: c.foods.filter((f) => {
        if (seen[f.id]) return false;
        if (!foodBlob(f, c).includes(q)) return false;
        seen[f.id] = true;
        return true;
      })
    }))
    .filter((c) => c.foods.length);
}

function rememberSearch(list, keyword, limit) {
  const cap = limit || 6;
  const q = String(keyword || "").trim();
  const prev = Array.isArray(list) ? list.map((x) => String(x)) : [];
  if (!q) return prev.slice(0, cap);
  return [q].concat(prev.filter((x) => x !== q)).slice(0, cap);
}

function recentAside(recent, hotWords) {
  const hot = {};
  (hotWords || []).forEach((w) => {
    hot[w] = true;
  });
  return (recent || []).filter((w) => w && !hot[w]);
}

module.exports = {
  HOT_WORDS,
  foodBlob,
  countFoods,
  filterMenu,
  rememberSearch,
  recentAside
};
