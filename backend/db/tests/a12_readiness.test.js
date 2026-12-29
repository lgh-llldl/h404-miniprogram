"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { validate, testConfig, checkTlsProfile } = require("../../deploy/config");
const { createPool } = require("../pool");
const { createAdapter } = require("../payment");
const { verifySource, checksums } = require("../../deploy/backup");
const { monitor } = require("../../deploy/monitor");
const { baseline, log } = require("../../deploy/probes");
function env(name) {
  const file = path.join(__dirname, "../../deploy/env", name + ".env.example");
  return require("node:util").parseEnv(fs.readFileSync(file, "utf8").replace("REPLACE_ME", randomUUID()));
}
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "a12-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("A12 lock before parsing, TLS profile cannot authorize production", () => {
  const tls = { PGSSLMODE: "verify-full", PGSSLROOTCERT: "/ca.pem" };
  checkTlsProfile(tls);
  for (const bad of [{ PGSSLMODE: "require" }, { PGSSLROOTCERT: "relative" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }])
    assert.throws(() => checkTlsProfile({ ...tls, ...bad }), /INVALID_TLS_PROFILE/);
  for (const e of [{ APP_ENV: "prod" }, { ...env("prod"), ...tls, H404_PROD_UNLOCK: randomUUID() },
    { ...env("test"), NODE_ENV: "production" }])
    for (const fn of [validate, testConfig, env => createPool({ env }), env => createAdapter({ env })])
      assert.throws(() => fn(e), /PROD_LOCKED/);
});
test("A12 isolated templates, no password export or live actions", async () => {
  const dev = env("dev"), e = env("test");
  assert.equal(validate(dev).database, "h404_pgtest_dev");
  assert.deepEqual(testConfig(e), { database: "h404_test_a11", port: 18111 });
  assert.throws(() => testConfig(dev), /TEST_ONLY/);
  assert.throws(() => createPool({ env: { ...e, DATABASE_URL: dev.DATABASE_URL } }), /UNSAFE/);
  for (const bad of [{ DATABASE_URL: dev.DATABASE_URL }, { DATABASE_URL: e.DATABASE_URL+"?sslmode=disable" },
    { H404_PROD_UNLOCK: "1" }, { H404_WECHAT_APP_SECRET: randomUUID() }, { PGSSLMODE: "disable" },
    { H404_LIVE_PAYMENT_ENABLED: "1" }, { H404_LIVE_SETTLEMENT: "1" },
    ...["PRINT","VOICE","WECOM","NOTIFICATION"].map(k => ({ ["H404_"+k+"_MODE"]: "live" }))])
    assert.throws(() => validate({ ...e, ...bad }), /INVALID_DEPLOY_CONFIG/);
  for (const channel of ["wechat_mock","alipay_mock"])
    assert.equal((await createAdapter({ env: {} }).prepay({ channel })).livePayment, false);
  assert.equal((await baseline()).length, 28);
});
test("A12 CLI rejects unsafe configuration without echoing credentials", () => {
  const secret = randomUUID();
  for (const entry of ["deploy/server", "deploy/deploy", "deploy/monitor", "deploy/backup",
    "deploy/restore_drill", "mock/server"]) {
    const result = spawnSync(process.execPath, [require.resolve("../../"+entry)], {
      env: { APP_ENV: "prod", DATABASE_URL: secret }, timeout: 3000, encoding: "utf8" });
    assert.equal(result.status, 1, entry);
    assert.ok(!(result.stdout+result.stderr).includes(secret));
  }
});
test("A12 backups require matching source and private regular files", t => {
  const dir = temporary(t);
  const c = { database: "h404_test_a11", schema: "public" };
  const file = path.join(dir, "h404_test_a11_public_20261227000000000_"+randomUUID()+".dump");
  for (const ext of ["", ".manifest.json"]) fs.writeFileSync(file+ext, "[]", { mode: 0o600 });
  fs.writeFileSync(file+".sha256", checksums(file), { mode: 0o600 });
  verifySource(file,c);
  assert.throws(() => verifySource(file,{ ...c, schema: "other" }), /BACKUP_SOURCE/);
  fs.chmodSync(dir, 0o755);
  assert.throws(() => verifySource(file,c), /UNSAFE/);
  fs.chmodSync(dir, 0o700);
  fs.appendFileSync(file,"x");
  assert.throws(() => verifySource(file,c), /CHECKSUM/);
  fs.renameSync(file,file+".original");
  fs.symlinkSync(file+".original",file);
  assert.throws(() => verifySource(file,c), /UNSAFE/);
});
test("A12 probe logs and monitor tolerate non-object lines, emit no raw data", async t => {
  const dir = temporary(t), file = dir+"/api", sink = dir+"/alerts";
  const secret = randomUUID();
  const res = new (require("node:events").EventEmitter)();
  res.setHeader = () => {};
  res.statusCode = 503;
  res.body = secret;
  const output = t.mock.method(console, "log", () => {});
  log(res, { totalCount: 1, idleCount: 0, waitingCount: 0, password: secret });
  res.emit("finish");
  const line = output.mock.calls[0].arguments[0];
  output.mock.restore();
  assert.ok(!line.includes(secret));
  fs.writeFileSync(file, ["null","false","[]","{",line].join("\n"));
  t.mock.method(global, "fetch", async () => new Response("ok"));
  const pool = { options: { max: 5 }, query: async sql => ({
    rows: sql.includes("pg_stat_activity") ? [] : [{ dead: true, events: [{ kind: "payment.exception", id: "fixture", time: Date.now() }], payload: secret }]
  }) };
  const result = await monitor(pool, 18111, file, sink);
  assert.equal(result.exceptions, 1);
  assert.ok(!result.alerts.includes("logs_or_pid"));
  for (const signal of ["dead","exceptions","payment.exception"]) assert.ok(result.alerts.includes(signal));
  assert.ok(!fs.readFileSync(sink,"utf8").includes(secret));
});
test("A12 HTTP workbench only accepts known merchant identities", async t => {
  const server = await require("../../mock/server").start(0);
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1";
  for (const actorId of ["unknown", ["mer_hot_a"], "constructor"]) {
    const response = await fetch(base+"/auth/workbench", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "merchant", actorId })
    });
    assert.equal(response.status, 403);
    assert.ok(!JSON.stringify(await response.json()).includes("mock-merchant-"));
  }
  const denied = await fetch(base+"/merchant/settings", {
    headers: { authorization: "Bearer mock-customer-usr_customer_demo" }
  });
  assert.equal(denied.status, 403);
});
test("A12 login cannot use network without injected test transport", async t => {
  const original = process.env;
  process.env = { ...original, H404_WECHAT_LOGIN_MODE: "wechat", H404_WECHAT_APP_ID: "stub-a",
    H404_WECHAT_APP_SECRET: randomUUID() };
  t.after(() => { process.env = original; });
  const network = t.mock.method(global, "fetch", async () => { throw Error("unexpected"); });
  await assert.rejects(require("../pg_auth").route({}, "POST", "/auth/wechat", { code: "fixture" }),
    { code: "LOGIN_DISABLED" });
  assert.equal(network.mock.callCount(), 0);
});
