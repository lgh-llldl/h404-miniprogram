const { round2 } = require("../utils/format");

const COUPONS = [
  {
    id: "c1",
    title: "崩溃星期三 · 四人桶券",
    desc: "仅星期三 · 购物车含四人桶 · 不改价",
    tag: "¥39.9",
    off: 0,
    weekday: 3,
    dayText: "仅星期三可用",
    needId: "bucket-4",
    needText: "需含崩溃四人桶"
  },
  { id: "c2", title: "新客独行盒减 2 元", desc: "满 10 元床位专送可用", tag: "-¥2", off: 2, min: 10 },
  { id: "c3", title: "多酱两包", desc: "加购分装 · 不渗油", tag: "赠酱", off: 0, gift: "多酱两包" },
  { id: "c4", title: "室友裂变券", desc: "满 25 元 · 分享寝室群后可用", tag: "-¥3", off: 3, min: 25 }
];

function _store(key, fallback) {
  try {
    if (typeof wx !== "undefined" && wx.getStorageSync) return wx.getStorageSync(key) || fallback;
  } catch (e) {}
  return fallback;
}

function listCoupons() {
  const claimed = _store("h404_claimed", {});
  const selected = _store("h404_selected_coupon", "");
  return COUPONS.map((c) => ({
    ...c,
    claimed: !!claimed[c.id],
    selected: selected === c.id
  }));
}

function claimedCount(claimed) {
  const map = claimed && typeof claimed === "object" ? claimed : _store("h404_claimed", {});
  if (!map || typeof map !== "object") return 0;
  return COUPONS.filter((c) => !!map[c.id]).length;
}

function getSelected(explicitId) {
  const id = arguments.length ? explicitId : _store("h404_selected_coupon", "");
  if (!id) return null;
  return COUPONS.find((c) => c.id === id) || null;
}

function couponLabel(selected) {
  if (!selected || !selected.title) return "暂未选券";
  const off = Number(selected.off || 0);
  return off ? (selected.title + " -¥" + off) : selected.title;
}

function evaluateCoupon(coupon, ctx) {
  const box = ctx || {};
  if (!coupon) return { ok: false, off: 0, reason: "未选券" };
  if (coupon.weekday != null && Number(box.weekday) !== Number(coupon.weekday)) {
    return { ok: false, off: 0, reason: coupon.dayText || "今天不可用" };
  }
  if (coupon.needId) {
    const has = (box.items || []).some((i) => i.id === coupon.needId && Number(i.num) > 0);
    if (!has) return { ok: false, off: 0, reason: coupon.needText || "需含指定餐品" };
  }
  const sub = round2(box.subtotal || 0);
  const min = Number(coupon.min) || 0;
  if (min > 0 && sub + 1e-9 < min) {
    const gap = round2(min - sub);
    return { ok: false, off: 0, reason: "还差 ¥" + gap.toFixed(2) };
  }
  const off = round2(coupon.off || 0);
  if (off > 0) return { ok: true, off, reason: "可减 ¥" + off.toFixed(2) };
  if (coupon.gift) return { ok: true, off: 0, reason: "备注赠酱，不改价" };
  return { ok: true, off: 0, reason: "可用，不改价" };
}

function annotate(list, ctx) {
  return (list || []).map((c) => {
    const ev = evaluateCoupon(c, ctx || {});
    return Object.assign({}, c, {
      usable: ev.ok,
      reason: ev.reason,
      applyOff: ev.ok ? ev.off : 0
    });
  });
}

module.exports = {
  COUPONS,
  listCoupons,
  claimedCount,
  getSelected,
  couponLabel,
  evaluateCoupon,
  annotate
};
