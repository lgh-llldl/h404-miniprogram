const { calcTotal, calcCount } = require("./cart");
const { evaluateCoupon } = require("../data/coupons");
const { round2, money } = require("./format");

function quote({ items, coupon, weekday }) {
  const list = items || [];
  const subtotal = round2(calcTotal(list));
  const ev = evaluateCoupon(coupon, { subtotal, weekday, items: list });
  const off = coupon && ev.ok ? round2(ev.off) : 0;
  const pay = round2(Math.max(0, subtotal - off));
  return {
    count: calcCount(list),
    subtotal,
    off,
    pay,
    delivery: 0,
    couponOk: !!(coupon && ev.ok),
    couponReason: coupon ? ev.reason : "未选券",
    gift: coupon && ev.ok && coupon.gift ? coupon.gift : "",
    subtotalText: money(subtotal),
    offText: money(off),
    payText: money(pay)
  };
}

module.exports = { quote };
