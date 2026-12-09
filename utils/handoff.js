const { normalizePhone } = require("./place");

/** What a student or floor captain does when the rider arrives. */

const STUDENT_STEPS = [
  "骑手到门口先别挂，可能是隐私号",
  "进不了楼，就叫楼长或室友下来接",
  "不要挂在门把手上，也不要放进快递柜",
  "亲手拿到，才算送到"
];

const CAPTAIN_DUTIES = [
  "每栋只收 1 人，而且要真住这栋",
  "骑手进不了门时，下楼把餐交到同学手里",
  "楼栋群每天最多 2 条，只发能下单的事"
];

function captainMissing(bed, phone) {
  if (!String(bed || "").trim()) return "写下寝室和床位，如 312 · 上铺A";
  if (!/^1\d{10}$/.test(normalizePhone(phone))) return "手机号要 11 位，班长联系用";
  return "";
}

module.exports = { STUDENT_STEPS, CAPTAIN_DUTIES, captainMissing };
