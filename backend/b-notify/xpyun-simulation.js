"use strict";
// https://www.xpyun.net/open/index.html — offline contract only. No vendor host or secrets.
const { createHash } = require("node:crypto");

function createXpyunSimulation({ port, merchantId, sn, timeout = 350 }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof merchantId !== "string" || !merchantId ||
      typeof sn !== "string" || !/^TEST[A-Za-z0-9]{1,28}$/.test(sn) ||
      !Number.isInteger(timeout) || timeout < 1 || timeout > 400) throw Error("INVALID_SIMULATION");
  async function post(method, fields) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const user = "simulation";
    const sign = createHash("sha1").update(user + "fixture" + timestamp).digest("hex");
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/api/openapi/xprinter/" + method, {
        method: "POST", headers: { "Content-Type": "application/json;charset=UTF-8" },
        body: JSON.stringify({ user, timestamp, sign, ...fields }),
        redirect: "error", signal: AbortSignal.timeout(timeout)
      });
      if (!res.ok) return;
      const body = await res.json();
      if (body?.code === 0) return body.data;
    } catch { /* No request or response logging. */ }
  }
  async function bind() {
    const data = await post("addPrinters", { items: [{ sn, name: "H404 TEST" }] });
    return Array.isArray(data?.success) && data.success.length === 1 && data.success[0] === sn &&
      Array.isArray(data.fail) && data.fail.length === 0;
  }
  async function status() {
    const n = await post("queryPrinterStatus", { sn });
    return [0, 1, 2].includes(n) ? ["offline", "online", "fault"][n] : "unknown";
  }
  async function simulatePrint(job) {
    if (job.channel !== "hot_food" || job.merchantId !== merchantId) return "unknown";
    if (job.action === "query") {
      // false means not yet printed. Never treat it as permission to resubmit.
      if (!job.xpyunRef) return "unknown";
      return await post("queryOrderState", { orderId: job.xpyunRef }) === true ? "printed" : "unknown";
    }
    if (job.action !== "submit" || job.xpyunRef || !job.jobId) return "unknown";
    // Only allow kitchen header, issued number, date and validated catalog lines.
    const lines = job.ticket.split("\n").filter(s =>
      /^(【厨房原单】|【补打，非新增订单】|订单号  .+|营业日  [0-9-]+|[^ ].* ×[0-9]+)$/.test(s));
    const content = lines.join("<BR>") + "<BR>";
    if (lines.some(s => /[<>\x00-\x1f]/.test(s)) || !lines.some(s => s.startsWith("订单号  ")) ||
        !lines.some(s => / ×[0-9]+$/.test(s)) || Buffer.byteLength(content) > 12288) return "unknown";
    const idempotent = createHash("sha256").update(job.jobId).digest("hex").slice(0, 32);
    const ref = await post("print", { sn, content, copies: 1, mode: 0, voice: 1, idempotent });
    return typeof ref === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(ref) ? { accepted: ref } : "unknown";
  }
  return { bind, status, simulatePrint };
}
module.exports = { createXpyunSimulation };
