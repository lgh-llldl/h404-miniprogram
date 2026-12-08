/** Copy for the My tab. Counts come from the page; this only builds sentences. */

function profileCopy(input) {
  const src = input || {};
  const orderCount = Number(src.orderCount) || 0;
  const couponCount = Number(src.couponCount) || 0;
  const ticketCount = Number(src.ticketCount) || 0;
  const a = src.address || null;
  const room = a && a.room ? String(a.room).trim() : "";
  const bed = a && a.bed ? String(a.bed).trim() : "";
  const bound = !!(a && a.dorm && room && bed);
  return {
    bedText: bound ? a.dorm + " " + room + "室 " + bed : "还没绑定床位",
    bedHint: bound ? "到门口出示给骑手" : "先填楼栋、寝室和床位",
    couponHint: couponCount > 0 ? "已领 " + couponCount + " 张，结算时选用" : "还没领券，去卡包看看",
    ticketHint: ticketCount > 0 ? ticketCount + " 条少餐记录，等班长看" : "还没有少餐退补",
    orderHint: orderCount > 0 ? "点进去看送到哪一步" : "还没有订单"
  };
}

module.exports = { profileCopy };
