const BED_PRESETS = ["上铺A", "上铺B", "下铺A", "下铺B"];

function previewPlace(dorm, room, bed) {
  const r = String(room || "").trim();
  const b = String(bed || "").trim();
  if (!dorm || !r || !b) return "";
  return dorm + " " + r + "室 " + b;
}

function roomLooksOk(room) {
  return /^\d{3,4}$/.test(String(room || "").trim());
}

function missingField(room, bed, phone) {
  if (!String(room || "").trim()) return "先填寝室号，如 312";
  if (!roomLooksOk(room)) return "寝室号用 3 到 4 位数字";
  if (!String(bed || "").trim()) return "点一个床位，或自己写上铺/下铺";
  const p = String(phone || "").trim();
  if (!/^1\d{10}$/.test(p)) return "手机号要 11 位，骑手核对用";
  return "";
}

module.exports = { BED_PRESETS, previewPlace, roomLooksOk, missingField };
