const BED_PRESETS = ["上铺A", "上铺B", "下铺A", "下铺B"];

function normalizeRoom(room) {
  return String(room || "").replace(/房间|寝室|室/g, "").trim();
}

function normalizePhone(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 13 && digits.indexOf("86") === 0) digits = digits.slice(2);
  return digits;
}

function previewPlace(dorm, room, bed) {
  const r = normalizeRoom(room);
  const b = String(bed || "").trim();
  if (!dorm || !r || !b) return "";
  return dorm + " " + r + "室 " + b;
}

function placeLine(address) {
  const a = address || {};
  const full = previewPlace(a.dorm, a.room, a.bed);
  if (full) return full;
  const room = normalizeRoom(a.room);
  return [a.dorm, room ? room + "室" : "", a.bed]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(" ");
}

function roomLooksOk(room) {
  return /^\d{3,4}$/.test(String(room || "").trim());
}

function missingField(room, bed, phone) {
  const r = normalizeRoom(room);
  if (!r) return "先填寝室号，如 312";
  if (!roomLooksOk(r)) return "寝室号用 3 到 4 位数字";
  if (!String(bed || "").trim()) return "点一个床位，或自己写上铺/下铺";
  if (!/^1\d{10}$/.test(normalizePhone(phone))) return "手机号要 11 位，骑手核对用";
  return "";
}

module.exports = {
  BED_PRESETS,
  normalizeRoom,
  normalizePhone,
  previewPlace,
  placeLine,
  roomLooksOk,
  missingField
};
