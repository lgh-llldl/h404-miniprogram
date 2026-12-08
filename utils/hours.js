function nowHour() {
  return new Date().getHours();
}

function isOpen(hour) {
  const h = typeof hour === "number" ? hour : nowHour();
  // dorm kitchen demo: 10:00-01:00 next day
  return h >= 10 || h < 1;
}

function statusText(hour) {
  return isOpen(hour) ? "营业中 · 宿舍专送" : "已打烊 · 白天 10:00 起送";
}

module.exports = { nowHour, isOpen, statusText };
