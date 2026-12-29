const { BED_PRESETS } = require("./place");
const phone = require("./phoneTest");
const localTest = phone.enabled && phone.scope.startsWith(":local:");
function usableAddress(a) {
  return !!a && BED_PRESETS.includes(a.bed) && (!localTest ||
    (!!a.addressId && a.owner === require("./auth").getSession()?.userId && a.run === phone.scope));
}
async function saveTestAddress(a) {
  const auth = require("./auth");
  const session = await auth.ensureSession();
  const buildingId = "building_demo_00" + a.dorm[0];
  const row = await require("./vip").request("/addresses", {
    buildingId, roomNo: a.room, bedLabel: a.bed, contactPhone: a.phone, contactName: "同学"
  }, undefined, session);
  if (auth.getSession()?.token !== session.token || !row.addressId || row.buildingId !== buildingId ||
      row.roomNo !== a.room || row.bedLabel !== a.bed) throw Error("地址未确认");
  Object.assign(a, { addressId: row.addressId, owner: session.userId, run: phone.scope });
}
module.exports = { localTest, usableAddress, saveTestAddress };
