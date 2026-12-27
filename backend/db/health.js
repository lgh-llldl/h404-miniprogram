"use strict";

const { createServer } = require("node:http");
const { randomUUID } = require("node:crypto");
const { createPool } = require("./pool");

function healthServer(db) {
  return createServer(async (req, res) => {
    const requestId = randomUUID();
    function send(status, code, data) {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ code, message: status === 200 ? "成功" : code, data, requestId }));
    }
    const [pathname] = req.url.split("?", 1);
    if (req.method !== "GET" || !["/health", "/api/v1/health"].includes(pathname)) {
      return send(404, "NOT_FOUND", null);
    }
    try {
      await db.query("SELECT 1");
      send(200, "OK", { status: "ok", dbMode: "postgres" });
    } catch {
      send(503, "DB_UNAVAILABLE", null);
    }
  });
}

function start() {
  if (process.env.H404_DB_MODE !== "postgres") throw new Error("H404_DB_MODE_REQUIRED");
  const port = Number(process.env.H404_PG_PORT || 18082);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [18080, 18081].includes(port)) {
    throw new Error("INVALID_HEALTH_PORT");
  }
  const pool = createPool();
  const server = healthServer(pool);
  server.once("close", () => pool.end());
  server.once("error", () => {
    console.error("PG_HEALTH_LISTEN_FAILED");
    process.exitCode = 1;
    server.close();
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
  server.listen(port, "127.0.0.1", () => console.log("PG01 health on http://127.0.0.1:" + port + "/health"));
}

if (require.main === module) {
  try {
    start();
  } catch {
    console.error("Check H404_DB_MODE=postgres, H404_PG_PORT and PostgreSQL environment");
    process.exitCode = 1;
  }
}

module.exports = { healthServer };
