"use strict";
const fs = require("node:fs"),
  { execFileSync } = require("node:child_process");
function usage(pids) {
  if (!pids.length) return null;
  const rows = execFileSync("ps", ["-o", "pcpu=,rss=", "-p", pids.join(",")], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
    .trim()
    .split("\n");
  let cpu = 0,
    rssKiB = 0;
  for (const row of rows) {
    const [pct, kb] = row.trim().split(/\s+/).map(Number);
    cpu += pct;
    rssKiB += kb;
  }
  return { processes: rows.length, cpuPercent: +cpu.toFixed(2), rssKiB };
}
function tail(log) {
  const limit = Number(process.env.A11_LOG_TAIL_BYTES ?? 4 * 1024 * 1024);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64 * 1024 * 1024)
    throw Error("TAIL_LIMIT");
  const fd = fs.openSync(log, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.min(size, limit + 1));
    const n = fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    const lines = buf.toString("utf8", 0, n).split("\n");
    if (size > limit) lines.shift();
    return lines;
  } finally {
    fs.closeSync(fd);
  }
}
async function monitor(pool, port, log, sink) {
  const result = { time: Date.now(), exceptions: 0 },
    alerts = [];
  for (const path of ["healthz", "readyz"]) {
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/" + path, {
        signal: AbortSignal.timeout(4500),
        redirect: "error",
      });
      result[path] = r.status;
      await r.text();
    } catch {
      result[path] = 0;
    }
    if (result[path] !== 200) alerts.push(path);
  }
  let pid;
  try {
    for (const line of tail(log)) {
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        continue;
      }
      if (!r || typeof r !== "object" || Array.isArray(r)) continue;
      if ((r.event === "started" && r.port === port) || r.requestId)
        pid = r.pid;
      if (
        r.time >= result.time - 60000 &&
        (r.status >= 500 ||
          [
            "fatal",
            "child_exit",
            "startup_failed",
            "PG_IDLE_CONNECTION_ERROR",
          ].includes(r.event))
      )
        result.exceptions++;
    }
    if (!Number.isSafeInteger(pid) || pid < 1) throw Error("PID");
    result.api = usage([pid]);
  } catch {
    alerts.push("logs_or_pid");
  }
  try {
    const { rows } = await pool.query(
      "SELECT pid, application_name, state FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()",
    );
    const app = rows.filter((r) => r.application_name === "h404-pg01");
    result.pool = {
      connections: app.length,
      active: app.filter((r) => r.state === "active").length,
      max: pool.options.max,
    };
    result.pg = usage(rows.map((r) => r.pid));
    if (result.pool.active >= pool.options.max * 0.8) alerts.push("pool");
  } catch {
    alerts.push("postgres");
  }
  // 仅回传固定告警类别，禁止输出事件载荷和业务标识。
  try {
    const { rows: [signals] } = await pool.query(`
      SELECT EXISTS (SELECT FROM skus WHERE inventory_mode='tracked' AND stock_qty IS NULL) AS stock,
        EXISTS (SELECT FROM outbox_deliveries WHERE state='dead') AS dead,
        EXISTS (SELECT FROM outbox_deliveries WHERE state='leased' AND lease_until<now()) AS expired,
        EXISTS (SELECT FROM outbox_deliveries WHERE state='retry' AND next_attempt_at<=now()) AS retry,
        EXISTS (SELECT FROM notification_jobs WHERE status='failed_final') AS notification_failed,
        EXISTS (SELECT FROM outbox_events WHERE status='failed') AS publish_failed,
        ARRAY(SELECT DISTINCT event_type FROM outbox_events
          WHERE created_at>=now()-interval '1 minute' AND event_type IN
          ('payment.exception','refund.exception','merchant.timeout','delivery.timeout',
           'print.failed','voice.failed','notification.failed')) AS events`);
    for (const key of ["stock", "dead", "expired", "retry", "notification_failed", "publish_failed"])
      if (signals[key]) alerts.push(key);
    alerts.push(...signals.events);
  } catch {
    alerts.push("business_metrics_unavailable");
  }
  const disk = fs.statfsSync(".");
  result.disk = {
    availableBytes: disk.bavail * disk.bsize,
    usedPercent: +(100 * (1 - disk.bfree / disk.blocks)).toFixed(2),
  };
  if (result.disk.usedPercent >= 85) alerts.push("disk");
  if (result.exceptions) alerts.push("exceptions");
  for (const key of ["api", "pg"])
    if (result[key]?.cpuPercent >= 85 || result[key]?.rssKiB >= 1572864)
      alerts.push(key);
  result.alerts = alerts;
  if (alerts.length)
    fs.appendFileSync(sink, JSON.stringify(result) + "\n", { mode: 0o600 });
  return result;
}
module.exports = { monitor };
async function main() {
  const { port } = require("./config").testConfig(),
    pool = require("../db/pool").createPool();
  try {
    console.log(
      JSON.stringify(await monitor(pool, port, ...process.argv.slice(2))),
    );
  } finally {
    await pool.end();
  }
}
if (require.main === module)
  main().catch(() => {
    console.error("MONITOR_FAILED");
    process.exitCode = 1;
  });
