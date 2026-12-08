const COUPONS = [
  { id: "c1", title: "崩溃星期三 · 四人桶券", desc: "周三可用 · 人工核销 · 寝室局", tag: "¥39.9", off: 0 },
  { id: "c2", title: "新客独行盒减 2 元", desc: "首单床位专送可用", tag: "-¥2", off: 2 },
  { id: "c3", title: "多酱两包", desc: "加购分装 · 不渗油", tag: "赠酱", off: 0 },
  { id: "c4", title: "室友裂变券", desc: "分享寝室群后人工发", tag: "裂变", off: 0 }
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

function walletState(list) {
  const rows = list || [];
  const total = rows.length;
  const claimed = rows.filter((c) => c.claimed).length;
  const left = rows.filter((c) => !c.claimed).length;
  const selected = rows.find((c) => c.selected);
  if (!total) {
    return { kind: "none", title: "现在没有可领的券", sub: "有新券时会出现在这里", left: 0 };
  }
  if (!claimed) {
    return { kind: "unclaimed", title: "还没领券", sub: "先领取，结算时再选用一张", left: left };
  }
  if (!selected) {
    return {
      kind: "unselected",
      title: "已领 " + claimed + " 张",
      sub: left ? "还有 " + left + " 张没领，领完再选一张去结算" : "还没选结算要用的那张",
      left: left
    };
  }
  return {
    kind: "selected",
    title: "结算将使用",
    sub: left ? selected.title + " · 还有 " + left + " 张没领" : selected.title,
    left: left
  };
}

module.exports = { COUPONS, listCoupons, claimedCount, getSelected, couponLabel, walletState };
