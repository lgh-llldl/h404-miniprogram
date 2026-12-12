/** Menu search. Filtering is live; history is only for a committed keyword. */

function normalizeKeyword(raw) {
  return String(raw == null ? "" : raw).trim();
}

function filterCategories(categories, keyword) {
  const list = categories || [];
  const key = normalizeKeyword(keyword);
  if (!key) return list;
  const seen = {};
  return list
    .map((c) => ({
      ...c,
      foods: (c.foods || []).filter((f) => {
        const hit =
          (f.name && f.name.indexOf(key) >= 0) ||
          (f.desc && f.desc.indexOf(key) >= 0) ||
          (f.tag && f.tag.indexOf(key) >= 0);
        if (!hit || seen[f.id]) return false;
        seen[f.id] = true;
        return true;
      })
    }))
    .filter((c) => c.foods.length);
}

function rememberSearch(history, keyword, limit) {
  const cap = Number(limit) > 0 ? Number(limit) : 6;
  const key = normalizeKeyword(keyword);
  const prev = (Array.isArray(history) ? history : [])
    .map((item) => normalizeKeyword(item))
    .filter(Boolean);
  if (!key) return prev.slice(0, cap);
  return [key].concat(prev.filter((item) => item !== key)).slice(0, cap);
}

module.exports = { normalizeKeyword, filterCategories, rememberSearch };
