"use strict";
const { randomUUID } = require("node:crypto");
const { filesIn } = require("../db/migrate");
let manifest;
async function baseline() {
  const files = (manifest ??= await filesIn());
  if (
    files.length !== 20 ||
    files.some((f, i) => Number(f.version.slice(0, 4)) !== i + 1)
  )
    throw Error("INVALID_BASELINE");
  return files;
}
async function check(pool, path) {
  if (path === "/healthz") return true;
  try {
    const files = await baseline();
    const { rows } = await pool.query(
      "SELECT version,checksum FROM schema_migrations ORDER BY version",
    );
    return (
      rows.length === files.length &&
      rows.every(
        (r, i) =>
          r.version === files[i].version && r.checksum === files[i].checksum,
      )
    );
  } catch {
    return false;
  }
}
function unavailable(e) {
  if (/^23/.test(e.code)) return false;
  return (
    /^(08...|3D000|28P01|28000|57P0[123]|53300|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN)$/.test(
      e.code,
    ) ||
    /database .+ does not exist|password authentication failed|connection terminated|timeout exceeded when trying to connect|connection timeout|client has encountered a connection error/i.test(
      e.message,
    )
  );
}
function log(res, pool) {
  const start = performance.now();
  // 客户端请求头可能含个人信息，日志单独生成关联号。
  const requestId = randomUUID();
  res.setHeader("X-Trace-Id", requestId);
  res.once("finish", () =>
    console.log(
      JSON.stringify({
        time: Date.now(),
        pid: process.pid,
        requestId,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - start),
        connections: pool.totalCount,
        busy: pool.totalCount - pool.idleCount,
        waiting: pool.waitingCount,
      }),
    ),
  );
}
module.exports = { check, baseline, unavailable, log };
