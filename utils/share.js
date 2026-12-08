const taste = require("./taste");

/** Share-card copy for dorm handoff. No third-party restaurant names. */

function oneLine(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

function shareCard(scene, extra) {
  const x = extra || {};
  let title = "H404 " + taste.hook + " · " + taste.line;
  let path = "/pages/index/index";
  if (scene === "menu") {
    title = x.catName ? "H404 " + x.catName + " · 选好了送到床" : "H404 点餐 · 选好了送到床";
    path = "/pages/menu/menu" + (x.cat ? "?cat=" + encodeURIComponent(x.cat) : "");
  } else if (scene === "goods") {
    title = "H404 " + (x.name || "宿舍专送") + " · 当面交到床";
    path = x.id ? "/pages/goods/goods?id=" + encodeURIComponent(x.id) : "/pages/menu/menu";
  } else if (scene === "bed") {
    title = x.bound && x.place ? "H404 床位核对 · " + x.place : "H404 床位码 · 当面交不进柜";
    path = "/pages/member/member";
  } else if (scene === "coupon") {
    title = "H404 寝室券 · 规则写在卡上";
    path = "/pages/coupons/coupons";
  } else if (scene === "play") {
    title = "H404 崩溃星期三 · 楼栋抽签";
    path = "/pages/play/play";
  } else if (scene === "reorder") {
    title = "H404 再来一单 · 热食送到床";
    path = "/pages/index/index";
  }
  return { title: oneLine(title).slice(0, 40), path };
}

module.exports = { shareCard };
