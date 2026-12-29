const STATUS = {
  paid: { student: "已付款，等出餐", tag: "active" },
  cooking: { student: "正在做，还没出楼", tag: "active" },
  ready: { student: "待骑手取餐", tag: "active" },
  picked: { student: "骑手已取，在路上", tag: "active" },
  building: { student: "进楼了，准备当面交", tag: "active" },
  delivered: { student: "已交到床位", tag: "done" }
};

function statusPhrase(status, fallbackText) {
  const row = STATUS[status];
  if (row) return row.student;
  const text = String(fallbackText || "").trim();
  return text || "处理中";
}

function statusTag(status) {
  const row = STATUS[status];
  return row ? row.tag : "active";
}

const FLOW_KEYS = ["paid", "cooking", "ready", "picked", "building", "delivered"];

function progressSteps(status) {
  const idx = FLOW_KEYS.indexOf(status);
  return FLOW_KEYS.map((key, i) => ({
    key: key,
    label: statusPhrase(key),
    on: idx >= 0 && i <= idx
  }));
}

function nextStatus(status) {
  const idx = FLOW_KEYS.indexOf(status);
  if (idx < 0 || idx >= FLOW_KEYS.length - 1) return "";
  return FLOW_KEYS[idx + 1];
}

function progressHint(status) {
  if (FLOW_KEYS.indexOf(status) < 0) return "这张单还在处理";
  if (status === "delivered") return "已经交到床位";
  return "现在：" + statusPhrase(status) + "。下一步：" + statusPhrase(nextStatus(status));
}

function missingOrderCopy() {
  return { title: "找不到这张单", sub: "服务端没有这张单，或无权查看，回订单列表看看" };
}

function emptyListCopy(filter, totalCount) {
  if (filter === "active" && totalCount > 0) {
    return { title: "没有进行中的单", sub: "已经交到床的，在「已送达」里" };
  }
  if (filter === "done" && totalCount > 0) {
    return { title: "还没有送到床的单", sub: "新单会先出现在「进行中」" };
  }
  return { title: "还没有订单", sub: "点一单，当面交到床位" };
}

function repeatTicket(latest, next, now) {
  if (!latest || !next) return false;
  if (String(latest.orderId || "") !== String(next.orderId || "")) return false;
  if (String(latest.text || "") !== String(next.text || "")) return false;
  const gap = Number(now) - Number(latest.createdAt);
  return gap >= 0 && gap < 3000;
}

module.exports = {
  STATUS,
  FLOW_KEYS,
  statusPhrase,
  statusTag,
  progressSteps,
  nextStatus,
  progressHint,
  missingOrderCopy,
  emptyListCopy,
  repeatTicket
};
