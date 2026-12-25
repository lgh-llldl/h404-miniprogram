"use strict";

const { Pool } = require("pg");

// PG01 仅在本机隔离库运行。连接串解析异常可能含凭据，不向 CLI 传递原始错误。
function connection(env, test) {
  const url = test ? env.H404_PG_TEST_DATABASE_URL : env.DATABASE_URL;
  if (!url) {
    if (test) throw new Error("TEST_DATABASE_URL_REQUIRED");
    return {
      host: env.PGHOST || "localhost", port: env.PGPORT || "5432",
      database: env.PGDATABASE, user: env.PGUSER, password: env.PGPASSWORD
    };
  }

  try {
    const parsed = new URL(url);
    if (!["postgresql:", "postgres:"].includes(parsed.protocol) || parsed.search || parsed.hash) {
      throw new Error();
    }
    return {
      host: parsed.hostname, port: parsed.port || "5432",
      database: decodeURIComponent(parsed.pathname.slice(1)),
      user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password)
    };
  } catch {
    throw new Error("INVALID_DATABASE_URL");
  }
}

function createPool({ env = process.env, test = false, schema = "public" } = {}) {
  const config = connection(env, test);
  if (!config.user || !config.database || !config.password || !/^\d+$/.test(config.port)
    || Number(config.port) < 1 || Number(config.port) > 65535) {
    throw new Error("DATABASE_CONFIG_REQUIRED");
  }
  const testDb = /^h404_pgtest(?:_[a-z0-9_]+)?$/.test(config.database);
  if (!["localhost", "127.0.0.1"].includes(config.host)
    || !(testDb || (!test && config.database === "h404_test"))
    || (schema !== "public" && !(test && /^h404_pgtest_[a-z0-9_]{1,48}$/.test(schema)))) {
    throw new Error("UNSAFE_DATABASE_TARGET");
  }

  const pool = new Pool({
    ...config,
    port: Number(config.port),
    max: 5,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
    statement_timeout: 30000,
    application_name: "h404-pg01",
    options: "-c timezone=UTC -c search_path=" + schema
  });
  pool.on("error", () => console.error("PG_IDLE_CONNECTION_ERROR"));
  return pool;
}

module.exports = { createPool };
