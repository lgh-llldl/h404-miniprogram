function pushRecentFood(food) {
  if (!food || !food.id) return;
  let list = [];
  try { list = wx.getStorageSync("h404_recent_foods") || []; } catch (e) { list = []; }
  list = list.filter((x) => x.id !== food.id);
  list.unshift({ id: food.id, name: food.name, price: food.price, emoji: food.emoji || "" });
  list = list.slice(0, 8);
  try { wx.setStorageSync("h404_recent_foods", list); } catch (e) {}
  return list;
}

function getRecentFoods() {
  try { return wx.getStorageSync("h404_recent_foods") || []; } catch (e) { return []; }
}

module.exports = { pushRecentFood, getRecentFoods };
