const taste = require("../utils/taste");
const { STUDENT_STEPS } = require("../utils/handoff");

const dormTips = [
  "骑手来电可能是隐私号，别挂。",
  "进不了楼 → 找楼长/同学交接。",
  "当面交前不要点「已送达」。",
  taste.pack + "，到床更稳。",
  taste.hook + " 可先抽签再下单。"
].concat(STUDENT_STEPS);

function randomTip() {
  return dormTips[Math.floor(Math.random() * dormTips.length)];
}

module.exports = { dormTips, randomTip };
