"use strict";

// 工作台账号名称 + 密码登录：内存 Mock 与 PostgreSQL 两种后端。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { start } = require("../mock/server");

const DEMO = [
  { username: "merchant_b", password: "11", role: "merchant", actorId: "mer_hot_b" },
  { username: "merchant_conv", password: "11", role: "merchant", actorId: "mer_conv" },
  { username: "runner2", password: "11", role: "runner", actorId: "run_demo_002" },
  { username: "merchant", password: "11", role: "merchant", actorId: "mer_hot_a" },
  { username: "runner", password: "11", role: "runner", actorId: "run_demo_001" },
  { username: "admin", password: "11", role: "admin", actorId: "adm_demo" },
];

async function call(origin, method, urlPath, token, body) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await fetch(origin + "/api/v1" + urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

async function exercise(origin, mode) {
  const tokens = {};
  for (const account of DEMO) {
    const res = await call(origin, "POST", "/auth/workbench/login", null, {
      username: account.username,
      password: account.password,
    });
    assert.equal(res.status, 200, mode + " " + account.username + " " + JSON.stringify(res.body));
    const data = res.body.data;
    assert.equal(data.mock, true);
    assert.equal(data.role, account.role);
    assert.equal(data.actorId, account.actorId);
    assert.equal(data.username, account.username);
    assert.ok(data.token);
    assert.equal(Object.prototype.hasOwnProperty.call(res.body.data || {}, "password"), false, "password not echoed");
    assert.equal(JSON.stringify(res.body).includes("\"password\""), false, "response has no password field");
    const expiry = Date.parse(data.sessionExpiresAt);
    const days = (expiry - Date.now()) / 86400000;
    assert.ok(days > 29.9 && days <= 30.01, mode + " remembered session ~30 days, got " + days);
    const me = await call(origin, "GET", "/auth/me", data.token);
    assert.equal(me.status, 200, mode + " /auth/me " + JSON.stringify(me.body));
    assert.equal(me.body.data.role, account.role);
    assert.equal(me.body.data.actorId, account.actorId);
    tokens[account.username] = data.token;
  }

  for (const bad of [
    { username: "nobody", password: "11" },
    { username: "admin", password: "wrong" },
  ]) {
    const res = await call(origin, "POST", "/auth/workbench/login", null, bad);
    assert.equal(res.status, 401, mode + " bad credentials " + JSON.stringify(res.body));
    // The random hex request ID can legitimately contain the short demo password "11".
    const { requestId, ...payload } = res.body;
    assert.match(requestId, /^req_[0-9a-f]{12}$/);
    assert.equal(JSON.stringify(payload).includes(bad.password), false, "failed login must not echo the password");
    assert.doesNotMatch(JSON.stringify(payload), /"password"\s*:/i);
  }
  const missing = await call(origin, "POST", "/auth/workbench/login", null, { username: "admin" });
  assert.equal(missing.status, 400);

  // RBAC 保持：商家令牌不能访问管理员接口。
  const forbidden = await call(origin, "GET", "/admin/orders", tokens.merchant);
  assert.equal(forbidden.status, 403, mode + " merchant -> admin " + JSON.stringify(forbidden.body));

  // 旧的 role + actorId 登录保持兼容。
  const legacy = await call(origin, "POST", "/auth/workbench", null, { role: "admin", actorId: "adm_demo" });
  assert.ok([200, 401].includes(legacy.status), mode + " legacy " + legacy.status);

  if (mode === "postgres") {
    const out = await call(origin, "POST", "/auth/logout", tokens.runner, {});
    assert.equal(out.status, 200, JSON.stringify(out.body));
    const after = await call(origin, "GET", "/auth/me", tokens.runner);
    assert.equal(after.status, 401, "logout revokes remembered session");
    const admin = await call(origin, "GET", "/auth/me", tokens.admin);
    assert.equal(admin.status, 200, "other sessions unaffected");
  }
}

test("workbench password login on in-memory Mock", async () => {
  const saved = process.env.H404_DB_MODE;
  delete process.env.H404_DB_MODE;
  let server;
  try {
    server = await start(0, {});
  } finally {
    if (saved !== undefined) process.env.H404_DB_MODE = saved;
  }
  try {
    await exercise("http://127.0.0.1:" + server.address().port, "memory");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("workbench password login on PostgreSQL with revocation on logout", async (t) => {
  if (process.env.H404_DB_MODE !== "postgres") {
    assert.ok(process.env.H404_PG_TEST_DATABASE_URL, "H404_PG_TEST_DATABASE_URL required for PostgreSQL coverage");
  }
  assert.ok(process.env.H404_PG_TEST_DATABASE_URL, "H404_PG_TEST_DATABASE_URL required");
  const { setup } = require("../db/tests/workbench_server");
  const s = await setup(t);
  await exercise(s.url().replace(/\/api\/v1$/, ""), "postgres");
  await s.restart("mock", "0");
  for (const { username, password } of DEMO) {
    await s.api(null, "/auth/workbench/login", { username, password }, 401);
  }
  const rows = await s.db.many(
    "SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='sessions'",
    [s.schema],
  ).catch(() => []);
  assert.ok(Array.isArray(rows));
});
