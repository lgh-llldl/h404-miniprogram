const { maskPhone } = require("./format");
const { normalizePhone, normalizeRoom } = require("./place");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function addressLine(address) {
  if (!address) return "";
  const room = normalizeRoom(address.room);
  const bed = text(address.bed);
  return [
    text(address.dorm),
    room ? room + "寝室" : "",
    /^[A-Za-z0-9]+$/.test(bed) ? bed + "床" : bed
  ].filter(Boolean).join(" · ");
}

function recipientName(address, user) {
  const a = address || {};
  const profile = user || {};
  return [
    a.name, a.recipientName, a.contactName, a.receiverName, a.receiver,
    profile.realName, profile.contactName, profile.name,
    profile.nickName, profile.nickname
  ].map(text).find(Boolean) || "";
}

function contactLine(address, user) {
  const a = address || {};
  const name = recipientName(a, user).replace(/1\d{10}/g, maskPhone);
  const phone = normalizePhone(a.phone);
  return [name, phone ? maskPhone(phone) : ""].filter(Boolean).join("  ");
}

function minutes(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

// ETA is owned by fulfillment/store configuration. Until the API supplies an
// administrator-entered window, checkout must state that it is awaiting it.
function deliveryEtaText(quote) {
  const q = quote || {};
  const sources = [q, q.deliveryEta, q.fulfillment, q.store, q.storeConfig].filter(Boolean);
  for (const source of sources) {
    for (const key of ["estimatedDeliveryText", "deliveryEtaText", "etaText", "estimatedDeliveryWindowText", "estimatedDeliveryTime"]) {
      const value = text(source[key]);
      if (value && value !== "尽快送达") return value;
    }
    const min = minutes(source.estimatedDeliveryMinutesMin ?? source.estimatedDeliveryMinMinutes ?? source.etaMinutesMin);
    const max = minutes(source.estimatedDeliveryMinutesMax ?? source.estimatedDeliveryMaxMinutes ?? source.etaMinutesMax);
    if (min && max && min !== max) return min + "–" + max + " 分钟";
    if (min || max) return "约 " + (min || max) + " 分钟";
  }
  return "等待确认";
}

module.exports = { addressLine, recipientName, contactLine, deliveryEtaText };
