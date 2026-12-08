/** Daily dorm lottery. One draw per local calendar day. No payment. */

const PRIZES = [
  { id: "miss-solo", text: "未中签 · 明天再来，可以先点独行盒" },
  { id: "sauce", text: "小奖：多酱两包券 · 班长核销，不自动扣款" },
  { id: "bucket", text: "中签 · 崩溃四人桶 39.9 券 · 班长核销，不自动扣款" },
  { id: "miss-share", text: "未中签 · 可以告诉室友，明天再抽" },
  { id: "fries", text: "小奖：薯条分装券 · 班长核销，不自动扣款" }
];

function dayKey(date) {
  const d = date instanceof Date ? date : new Date(date || Date.now());
  const pad = (n) => (n < 10 ? "0" + n : "" + n);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function alreadyDrawn(record, day) {
  return !!(record && record.day && record.day === day);
}

function drawPrize(roll) {
  const n = Number(roll);
  const x = n >= 0 && n < 1 ? n : 0;
  if (x < 0.18) return PRIZES[2];
  const i = Math.min(PRIZES.length - 1, Math.floor(x * PRIZES.length));
  return PRIZES[i];
}

function lotteryHint(isWed) {
  if (isWed) return "今天是崩溃星期三，抽完可以去点四人桶";
  return "每天能抽 1 次。不是星期三也可以抽，券留着再用";
}

module.exports = { PRIZES, dayKey, alreadyDrawn, drawPrize, lotteryHint };
