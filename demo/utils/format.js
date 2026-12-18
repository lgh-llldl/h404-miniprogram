const STATE_META = {
  unpaid: { label: "待支付", tone: "wait" },
  pending: { label: "待接单", tone: "warn" },
  accepted: { label: "制作中", tone: "work" },
  ready: { label: "已出餐待取", tone: "ready" },
  delivering: { label: "配送中", tone: "work" },
  delivered: { label: "已送达", tone: "ok" },
  refund_pending: { label: "待财务退款", tone: "bad" },
  refunded: { label: "已退款", tone: "muted" },
  cancelled: { label: "已取消", tone: "muted" },
  rejected: { label: "已拒单", tone: "bad" }
};

const TICKET_KIND_LABEL = {
  wrong: "错餐",
  missing: "漏餐",
  overtime: "超时"
};

const PAYMENT_STATE_LABEL = {
  unpaid: "未支付",
  paid: "已支付",
  refunded: "已退款"
};

function stateInfo(state) {
  return STATE_META[state] || { label: state || "未知", tone: "muted" };
}

function fenToYuan(fen) {
  const n = Number(fen);
  if (!Number.isFinite(n)) return "0.00";
  return (n / 100).toFixed(2);
}

function shortId(id) {
  const s = String(id || "");
  if (!s) return "--";
  return s.length <= 8 ? s.toUpperCase() : s.slice(-6).toUpperCase();
}

function fmtClock(ms) {
  if (!ms) return "";
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => (n < 10 ? "0" + n : String(n));
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatAddress(addr) {
  if (!addr) return "";
  return [addr.area, addr.dorm, addr.bed].filter(Boolean).join(" · ");
}

function copyText(text, label) {
  if (!text) return;
  wx.setClipboardData({
    data: String(text),
    success() {
      wx.showToast({ title: label ? `已复制${label}` : "已复制", icon: "none" });
    }
  });
}

module.exports = {
  STATE_META,
  TICKET_KIND_LABEL,
  PAYMENT_STATE_LABEL,
  stateInfo,
  fenToYuan,
  shortId,
  fmtClock,
  formatAddress,
  copyText
};
