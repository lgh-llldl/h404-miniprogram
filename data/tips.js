const taste = require("../utils/taste");

const dormTips = [
  "骑手来电可能是隐私号，先别挂。",
  "进不了楼，叫楼长或室友下来接。",
  "亲手拿到才算送到，不要放门口或进柜。",
  taste.pack + "，到床更稳。",
  taste.hook + " 可以先抽签，再下单。"
];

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
