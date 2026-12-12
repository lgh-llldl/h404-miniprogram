/** What checkout should show before the student can submit. */

function checkoutReady(input) {
  const src = input || {};
  const count = Number(src.count) || 0;
  if (count <= 0) {
    return {
      kind: "empty",
      title: "袋子是空的",
      sub: "先去选餐，再回来结算。当面交到床，不进柜。",
      cta: "去点餐"
    };
  }
  if (!src.hasAddress) {
    return {
      kind: "needBed",
      title: "还没填床位",
      sub: "结算前要写楼栋、寝室和床。骑手按这个当面交。",
      cta: "去填床位"
    };
  }
  if (!src.open) {
    return {
      kind: "closed",
      title: "厨房打烊了",
      sub: "10:00 到次日 01:00 可以下单。现在只能看菜单。",
      cta: "先看看菜单"
    };
  }
  return { kind: "ready", title: "", sub: "", cta: "提交订单（模拟支付）" };
}

function confirmLines(input) {
  const src = input || {};
  const count = Number(src.count) || 0;
  const pay = src.payText || "0.00";
  return [
    src.place || "床位还没写",
    count + " 件 · 应付 ¥" + pay,
    "模拟支付，不会扣真钱"
  ];
}

function payGate(state) {
  const src = state || {};
  if (src.locked || src.paid) return { ok: false, reason: "locked" };
  if (!src.open) return { ok: false, reason: "closed" };
  if (!(Number(src.count) > 0)) return { ok: false, reason: "empty" };
  return { ok: true, reason: "" };
}

/** Cap the coupon at the goods subtotal so the bill still adds up. */
function settleBill(subtotal, off) {
  const subCents = Math.round((Number(subtotal) || 0) * 100);
  const safeSub = subCents > 0 ? subCents : 0;
  const offCents = Math.round((Number(off) || 0) * 100);
  const cut = offCents > 0 ? Math.min(safeSub, offCents) : 0;
  return {
    subtotal: (safeSub / 100).toFixed(2),
    couponOff: cut / 100,
    pay: ((safeSub - cut) / 100).toFixed(2)
  };
}

module.exports = { checkoutReady, confirmLines, payGate, settleBill };
