const taste = require("../utils/taste");
const { STUDENT_STEPS } = require("../utils/handoff");

const dormTips = [
  "骑手来电可能是隐私号，先别挂。",
  taste.pack + "，到床更稳。",
  taste.hook + " 可以先抽签，再下单。",
  "床位码给骑手/楼长看，分享不带手机号。"
].concat(STUDENT_STEPS);

function tipAt(index) {
  if (!dormTips.length) return "";
  const n = Number(index);
  const i = n >= 0 && isFinite(n) ? Math.floor(n) % dormTips.length : 0;
  return dormTips[i];
}

function randomTip() {
  return tipAt(Math.floor(Math.random() * dormTips.length));
}

module.exports = { dormTips, tipAt, randomTip };
