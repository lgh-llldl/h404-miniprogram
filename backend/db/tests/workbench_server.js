"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { isolated } = require("./isolated");
async function setup(t, initial = "1", initialApp, beforeIdentity = false, serviceEnv = {}) {
  const { db, schema, pool } = await isolated(t, { empty: beforeIdentity });
  if (beforeIdentity) for (const file of (await require("../migrate").filesIn()).slice(0,8)) await db.query(file.sql);
  let child, port;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  async function restart(mode = "mock", fixtures = "1", app) {
    await stop();
    child = fork(require.resolve("./a05_process"), [schema], {
      env: {
        ...process.env,
        ...serviceEnv,
        H404_WECHAT_LOGIN_MODE: mode,
        H404_WECHAT_APP_SECRET: "",
        H404_WECHAT_APP_ID: app,
        H404_MOCK_FIXTURES: fixtures,
        H404_DB_MODE: "postgres",
      },
    });
    [port] = await once(child, "message", { signal: AbortSignal.timeout(10000) });
  }
  t.after(stop);
  await restart("mock", initial, initialApp);
  async function api(token, path, body, status = 200, method = body ? "POST" : "GET", key = randomUUID()) {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1" + path, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
        "x-request-id": "Tester-13000000000",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
    });
    const result = await res.json();
    assert.ok([status].flat().includes(res.status), res.status + path + JSON.stringify(result));
    return result.data;
  }
  return {
    api,
    pid: () => child.pid, schema, pool,
    db,
    restart,
    url: () => "http://127.0.0.1:" + port + "/api/v1",
    login: (code) => api(null, "/auth/wechat", { code }),
  };
}
module.exports = { setup };
