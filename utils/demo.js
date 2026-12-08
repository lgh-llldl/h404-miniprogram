const taste = require("./taste");

function seedDemoAddressIfEmpty() {
  try {
    if (wx.getStorageSync("h404_address")) return false;
  } catch (e) { return false; }
  const address = { dorm: "1号楼", room: "312", bed: "上铺A", phone: "13800138000" };
  try {
    wx.setStorageSync("h404_address", address);
    const app = getApp();
    if (app && app.saveAddress) app.saveAddress(address);
  } catch (e) {}
  return true;
}

function seedDemoCoupon() {
  try {
    const claimed = wx.getStorageSync("h404_claimed") || {};
    claimed.c2 = true;
    wx.setStorageSync("h404_claimed", claimed);
  } catch (e) {}
}

// Demo seed keeps dorm-only 当面交 defaults.
module.exports = { seedDemoAddressIfEmpty, seedDemoCoupon, taste };
