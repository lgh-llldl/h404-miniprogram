function nowHour() {
  return new Date().getHours();
}

function isOpen(hour) {
  const h = typeof hour === "number" ? hour : nowHour();
  // dorm kitchen demo: 10:00-01:00 next day
  return h >= 10 || h < 1;
}

function statusText(hour) {
  return isOpen(hour) ? "营业中 · 宿舍专送" : "已打烊 · 10:00 起才能下单";
}

function closedNotice(hour) {
  if (isOpen(hour)) {
    return { open: true, title: "营业中", content: "现在可以加购，当面交到床位。" };
  }
  return {
    open: false,
    title: "厨房打烊了",
    content: "10:00 到次日 01:00 可以下单。现在只能看菜单，不能加购或结算。"
  };
}

function emptyCartGuide(open) {
  if (open) {
    return {
      title: "袋子还是空的",
      lines: ["先点崩溃四人桶，或一个人的独行盒", "填好楼栋和床位，再去结算"],
      cta: "去点餐"
    };
  }
  return {
    title: "袋子是空的，厨房也打烊了",
    lines: ["菜单可以先看，加号现在不会进袋子", "10:00 开门后再结算"],
    cta: "先看看菜单"
  };
}

module.exports = { nowHour, isOpen, statusText, closedNotice, emptyCartGuide };
