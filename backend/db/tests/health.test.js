"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { healthServer } = require("../health");
const { createPool } = require("../pool");

test("PG01-12 健康探针带查询串返回 200，路径及方法仍精确匹配，断库返回 503", async t => {
  const pool = createPool({ test: true });
  const server = healthServer(pool);
  t.after(async () => {
    server.close();
    if (!pool.ended) await pool.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  async function check(path, status, code, method = "GET") {
    const res = await fetch("http://127.0.0.1:" + server.address().port + path, { method });
    assert.equal(res.status, status);
    const body = await res.json();
    assert.equal(body.code, code);
    assert.deepEqual(body.data, status === 200 ? { status: "ok", dbMode: "postgres" } : null);
    assert.ok(body.requestId);
  }
  for (const path of ["/health", "/health?ts=1", "/api/v1/health", "/api/v1/health?ts=1&x=?"]) {
    await check(path, 200, "OK");
  }
  await check("/health/details?ts=1", 404, "NOT_FOUND");
  await check("/health?ts=1", 404, "NOT_FOUND", "POST");
  await pool.end();
  await check("/health?ts=1", 503, "DB_UNAVAILABLE");
});
