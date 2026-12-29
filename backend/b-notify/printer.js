"use strict";

const { randomUUID } = require("node:crypto");
const { actor } = require("./routing");
const { check, id, orderNoOf, dormSummary } = require("./facts");
const { loadCatalog } = require("../mock/lib/catalog");
const { merchantRemark } = require("../mock/lib/remarks");
const catalog = loadCatalog();
const now = () => new Date().toISOString();
const reasons = new Set(["卡纸", "字迹不清", "小票遗失"]);

// The admin order view contains raw text. Only pass intact kitchen instructions
// after A's redaction. Never copy arbitrary names, addresses or codes into logs.
function note(value, address) {
  if (!value) return "无";
  const parts = merchantRemark(value, address).split(/[，,、。；;\s]+/).filter(Boolean);
  const safe = parts.filter(x => /^(?:不要|免|少|多|加|去|不加|另放|微)(?:辣|盐|油|糖|冰|葱|香菜|蒜|酱|番茄酱|餐具)$|^(?:分开装|分开打包|酱料另放|不辣|常温|加热)$/.test(x));
  if (safe.length !== parts.length) safe.push("其余备注请核对工作台");
  return safe.join("，") || "无";
}

function time(value) {
  if (!Number.isFinite(Date.parse(value))) return "未提供";
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
}

function render(job, view) {
  const { merchantId, merchantOrderId, copy } = job;
  const shop = catalog.merchants[merchantId];
  const rows = view.merchantOrders.filter(x => x.merchantOrderId === merchantOrderId);
  // A reprint keeps the parent order's issued label and day, even after midnight.
  const ono = view.displayOrderNo ?? orderNoOf(view);
  check(view.channel !== "convenience" && typeof ono === "string" &&
    (view.displayOrderNo == null || /^[0-9]{3,4}$/.test(ono)), "STORE_MISMATCH");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(view.businessDate) ? ["营业日  " + view.businessDate] : [];
  check(shop && view.orderId === job.orderId && rows.length === 1 &&
    rows[0].merchantId === merchantId && ono.length > 0, "STORE_MISMATCH");
  const lines = view.items.filter(x => x.merchantId === merchantId);
  check(lines.length, "MISSING_STORE_ITEMS");
  const dorm = dormSummary(view);
  const text = ["H404 小程序订单 · 模拟", copy ? "【补打，非新增订单】" : "【厨房原单】",
    shop.name, "订单号  " + ono, ...day, ...(dorm ? ["送达    " + dorm] : []), "子单 " + id(merchantOrderId), "────────────────"];
  for (const line of lines) {
    const sku = catalog.byId.get(line.skuId);
    const cups = line.noodleServiceQty ?? 0;
    check(sku && sku.merchantId === merchantId && sku.name === line.name &&
      Number.isSafeInteger(line.quantity) && line.quantity > 0 &&
      Number.isSafeInteger(cups) && cups >= 0 && cups <= line.quantity, "BAD_STORE_LINE");
    text.push(sku.name + (sku.specLabel ? " · " + sku.specLabel : "") + " ×" + line.quantity);
    if (cups) text.push("  冲泡 " + cups + " 份");
    text.push("  备注 " + note(line.remark, view.address));
  }
  return text.concat(["────────────────", "核对本店商品与订单号", "北京时间",
    "下单 " + time(view.createdAt), "接单 " + time(job.acceptedAt), "打印 " + time(job.printedAt),
    "批次 " + job.jobId]).join("\n");
}

function enqueue(state, event) {
  if (event.eventType !== "merchant.accepted" || event.result === "stale") return;
  const jobs = state.printJobs ||= [];
  if (jobs.some(j => j.merchantOrderId === event.merchantOrderId)) return;
  const { eventId, orderId, merchantId, merchantOrderId, occurredAt } = event;
  jobs.push({ channel: "hot_food", eventId, orderId, merchantId, merchantOrderId, acceptedAt: occurredAt,
    jobId: randomUUID(), copy: false, status: "queued", history: [] });
}

function createPrinter({ directory, journal, readOrder, simulate = ({ action }) => action === "submit" ? "printed" : "unknown" }) {
  const jobs = () => journal.printJobs();
  function allowed(p, job) {
    return (p.role === "admin" && p.audit === true) ||
      (p.role === "merchant" && p.merchantId === job.merchantId);
  }
  function list(handle) {
    const p = actor(directory, handle);
    check(["merchant", "admin"].includes(p.role), "FORBIDDEN");
    return jobs().filter(j => allowed(p, j)).map(({ orderId, xpyunRef, ...rest }) => rest);
  }
  function get(handle, jobId, write = false) {
    const p = actor(directory, handle);
    const job = jobs().find(j => j.jobId === jobId);
    check(job && allowed(p, job) && (!write || p.canReprint === true), "FORBIDDEN");
    return job;
  }
  function active(job, view) {
    return view.channel === "hot_food" && view.orderId === job.orderId && ["paid", "partially_refunded"].includes(view.paymentStatus) &&
      !["cancelled", "delivered"].includes(view.fulfillmentStatus) &&
      view.merchantOrders.some(s => s.merchantOrderId === job.merchantOrderId && s.merchantId === job.merchantId &&
        ["accepted", "preparing", "ready"].includes(s.kitchenStatus));
  }
  function record(job, action, status) {
    job.history.push({ at: now(), action, before: job.status, status });
    job.status = status;
    journal.savePrint(job);
  }
  // Local simulator deadline only. A late response cannot advance job state.
  async function invoke(input) {
    let timer;
    try {
      return await Promise.race([
        new Promise(resolve => { timer = setTimeout(() => resolve("timeout"), 500); }),
        Promise.resolve().then(() => simulate(input))
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function run(job) {
    // An uncertain result must be queried before another send is possible.
    const query = job.status === "unknown";
    try {
      let ticket;
      if (!query) {
        const view = await readOrder(job.orderId);
        if (!active(job, view)) return record(job, "stop", "cancelled");
        job.printedAt = now();
        ticket = render(job, view);
        record(job, "submit", "unknown");
      }
      const result = await invoke({ ticket, action: query ? "query" : "submit", jobId: job.jobId, copy: job.copy,
        channel: job.channel, merchantId: job.merchantId, xpyunRef: job.xpyunRef });
      if (!query && result?.accepted && typeof result.accepted === "string" &&
          /^[A-Za-z0-9_-]{1,100}$/.test(result.accepted)) job.xpyunRef = result.accepted;
      const status = result === "printed" ? "printed" :
        result === "not_printed" ? "retryable" : "unknown";
      record(job, query ? "query" : "receipt", status);
    } catch {
      record(job, "simulation_error", job.status === "unknown" ? "unknown" : "retryable");
    }
  }
  async function drain() {
    for (const job of jobs()) {
      if (["queued", "unknown", "retryable"].includes(job.status)) await run(job);
    }
  }
  async function preview(handle, jobId) {
    const job = get(handle, jobId);
    check(job.status === "printed", "NOT_PRINTED");
    const view = await readOrder(job.orderId);
    get(handle, jobId);
    check(active(job, view), "ORDER_CLOSED");
    return render(job, view);
  }
  async function reprint(handle, jobId, { reason, requestId, confirm } = {}) {
    const original = get(handle, jobId, true);
    check(confirm === true && reasons.has(reason) && !original.copy && original.status === "printed", "INVALID_REPRINT");
    const operator = id(actor(directory, handle).id);
    const key = id(requestId);
    const prior = jobs().find(j => j.operator === operator && j.requestId === key);
    if (prior) {
      check(prior.originalId === jobId && prior.reason === reason, "REQUEST_CONFLICT");
      return prior.jobId;
    }
    check(!jobs().some(j => j.originalId === jobId && !["printed", "cancelled"].includes(j.status)), "COPY_PENDING");
    const view = await readOrder(original.orderId);
    get(handle, jobId, true);
    check(active(original, view), "ORDER_CLOSED");
    const copy = { ...original, xpyunRef: undefined, jobId: randomUUID(), originalId: jobId, copy: true, operator, reason,
      requestId: key, status: "queued", printedAt: null, history: [] };
    record(copy, "authorized_reprint", "queued");
    await run(copy);
    return copy.jobId;
  }
  return { list, preview, reprint, drain };
}

module.exports = { createPrinter, enqueue, render };
