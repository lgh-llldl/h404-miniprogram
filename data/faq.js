const taste = require("../utils/taste");
const { statusText } = require("../utils/hours");
const { statusPhrase } = require("../utils/orderStatus");

function buildFaqs() {
  return [
    { q: "送到哪里？", a: "只送宿舍床位。" + taste.line + "。" },
    { q: "为什么不进柜？", a: "当面交少被偷，热食更稳。不要挂门把手，也不要放进快递柜。" },
    { q: taste.hook + "是什么？", a: taste.hook + "主推四人桶 " + taste.priceHook + "，可先抽签再点。" },
    { q: "少了餐怎么办？", a: "订单详情里提交少餐退补，班长跟进。" },
    { q: "分装为什么重要？", a: taste.pack + "，到床更脆，酱不渗。" },
    { q: "营业时间？", a: statusText() + "（演示档约 10:00–次日 01:00）。" },
    { q: "订单状态怎么看？", a: "例如「" + statusPhrase("building") + "」表示已进楼；「" + statusPhrase("delivered") + "」才算完成。" },
    { q: "券怎么用？", a: "先在卡包领取。结算时再选一张。班长核销，不会自动扣款。" },
    { q: "床位码给谁看？", a: "骑手到门口出示。核对寝室和床位后当面交，不进柜。" }
  ];
}

function faqByQuestion(q) {
  return buildFaqs().find((item) => item.q === q) || null;
}

module.exports = { buildFaqs, faqByQuestion };
