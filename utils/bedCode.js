const { STUDENT_STEPS } = require("./handoff");
const { maskPhone } = require("./format");

function bedPlace(address) {
  if (!address || !address.dorm) return "";
  const room = String(address.room || "").trim();
  const bed = String(address.bed || "").trim();
  if (!room || !bed) return "";
  return address.dorm + " " + room + "室 " + bed;
}

function bedCodeView(address, phone) {
  const place = bedPlace(address);
  const bound = !!place;
  const raw = String(phone || "").trim();
  return {
    bound: bound,
    place: place,
    title: bound ? "给骑手看这页" : "先绑定床位",
    sub: bound ? "核对寝室和床之后，当面拿走" : "没有床位，骑手对不上寝室",
    phoneText: raw ? "手机 " + maskPhone(raw) : "",
    steps: STUDENT_STEPS
  };
}

function copyText(codeId, place) {
  const id = String(codeId || "").trim() || "未生成";
  const where = place ? " " + place : " 未绑定床位";
  return "H404床位核对 " + id + where + " · 当面交不进柜";
}

module.exports = { bedPlace, bedCodeView, copyText };
