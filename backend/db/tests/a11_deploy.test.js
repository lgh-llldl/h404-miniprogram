"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const { randomUUID } = require("node:crypto");
const {
  fixture,
  hot,
  buyer,
  merchant,
  admin,
  runner,
} = require("./a10_fixture");
const { validate, testConfig } = require("../../deploy/config");
const { createPool, poolOptions } = require("../pool");
const { backup } = require("../../deploy/backup"),
  { drill } = require("../../deploy/restore_drill");
const { monitor } = require("../../deploy/monitor");
const { isolated } = require("./isolated");
const { start } = require("../../mock/server");
const live = process.env.A11_LIVE_E2E === "1";
function temp(t) {
  const dir = fs.mkdtempSync("/tmp/a11-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("A11 环境隔离和连接池", () => {
  const env = require("node:util").parseEnv(
    fs.readFileSync(
      path.join(__dirname, "../../deploy/env/test.env.example"),
      "utf8",
    ),
  );
  assert.throws(() => validate(env));
  const secret = randomUUID();
  env.DATABASE_URL = env.DATABASE_URL.replace("REPLACE_ME", secret);
  assert.equal(testConfig(env).database, "h404_test_a11");
  const accountTest = { ...env, H404_WORKBENCH_ACCOUNTS: "database", H404_MOCK_FIXTURES: "0" };
  assert.equal(testConfig(accountTest).database, "h404_test_a11");
  assert.throws(() => testConfig({ ...accountTest, H404_MOCK_FIXTURES: "1" }));
  assert.throws(() => testConfig({ ...accountTest, H404_WORKBENCH_ACCOUNTS: "demo" }));
  for (const changes of [
    { APP_ENV: "prod", H404_PROD_UNLOCK: randomUUID() },
    { H404_MOCK_HOST: "0.0.0.0" },
    { H404_LIVE_SETTLEMENT: "1" },
    { H404_PAYMENT_PROVIDER: "wechatpay" },
    { DATABASE_URL: env.DATABASE_URL.replace(/:\d+\//, ":1234/") },
    { PG_POOL_MAX: "51" },
    { PG_STATEMENT_TIMEOUT_MS: "0" },
  ])
    assert.throws(
      () => validate({ ...env, ...changes }),
      (e) => !e.message.includes(secret),
    );
  assert.throws(() => createPool({ env: { ...env, APP_ENV: "dev" } }));
  assert.equal(poolOptions({}).max, 5);
  assert.deepEqual(
    poolOptions({
      PG_POOL_MAX: "9",
      PG_CONNECT_TIMEOUT_MS: "40",
      PG_IDLE_TIMEOUT_MS: "100",
      PG_STATEMENT_TIMEOUT_MS: "900",
    }),
    {
      max: 9,
      connectionTimeoutMillis: 40,
      idleTimeoutMillis: 100,
      statement_timeout: 900,
    },
  );
});
async function serve(t, env, schema) {
  const old = process.env;
  process.env = {
    ...old,
    ...env,
    H404_DB_MODE: "postgres",
    H404_MOCK_FIXTURES: "1",
    H404_WECHAT_LOGIN_MODE: "mock",
  };
  let server;
  try {
    server = await start(0, { testSchema: schema, lazyInit: true });
  } finally {
    process.env = old;
  }
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await server.drained;
  });
  return "http://127.0.0.1:" + server.address().port;
}
test("A11 断连、缺迁移和告警", async (t) => {
  const { schema, pool } = await isolated(t, { empty: true });
  const base = await serve(t, {}, schema);
  assert.equal((await fetch(base + "/readyz")).status, 503);
  const url = new URL(process.env.H404_PG_TEST_DATABASE_URL);
  url.port = 1;
  const down = await serve(t, { H404_PG_TEST_DATABASE_URL: url.href }, schema);
  assert.equal((await fetch(down + "/healthz")).status, 200);
  assert.equal((await fetch(down + "/api/v1/health")).status, 200);
  assert.equal((await fetch(down + "/readyz")).status, 503);
  const res = await fetch(down + "/api/v1/products?channel=hot_food");
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "DB_UNAVAILABLE");
  const dir = temp(t),
    log = dir + "/log",
    sink = dir + "/alerts";
  fs.writeFileSync(log, JSON.stringify({ status: 500, time: Date.now() }));
  await monitor(pool, +new URL(down).port, log, sink);
  const result = JSON.parse(fs.readFileSync(sink));
  assert.ok(result.alerts.includes("readyz"));
  assert.equal(result.exceptions, 1);
  const event = JSON.stringify({ event: "child_exit", time: Date.now() });
  fs.writeFileSync(
    log,
    event + "\n" + "x".repeat(5 * 1024 * 1024) + "\n" + event + "\n",
  );
  const previous = process.env.A11_LOG_TAIL_BYTES;
  let large;
  try {
    process.env.A11_LOG_TAIL_BYTES = "4194304";
    large = await monitor(pool, +new URL(down).port, log, sink);
  } finally {
    if (previous === undefined) delete process.env.A11_LOG_TAIL_BYTES;
    else process.env.A11_LOG_TAIL_BYTES = previous;
  }
  assert.equal(large.exceptions, 1);
  assert.ok(large.alerts.includes("exceptions"));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(sink, "utf8").trim().split("\n").at(-1)),
    large,
  );
  url.port = new URL(process.env.H404_PG_TEST_DATABASE_URL).port;
  url.pathname = "/h404_pgtest_" + randomUUID().replaceAll("-", "");
  const missing = await serve(
    t,
    { H404_PG_TEST_DATABASE_URL: url.href },
    schema,
  );
  const failure = await fetch(missing + "/api/v1/products?channel=hot_food");
  assert.equal(failure.status, 503);
  assert.equal((await failure.json()).code, "DB_UNAVAILABLE");
});
async function exercise(t, ctx) {
  const { api, complete, settle } = await fixture(t, ctx);
  await api(buyer, "/admin/finance/ledger", null, 403);
  await api(buyer, "/merchant/orders", null, 403);
  await api(merchant, "/merchant/bills?merchantId=mer_hot_b", null, 403);
  await complete(hot);
  const events = (await api(admin, "/events/outbox/claim", { pageSize: 50 }))
    .items;
  assert.ok(events.length);
  for (const { event, leaseToken } of events)
    await api(admin, "/events/outbox/ack", {
      eventId: event.eventId,
      leaseToken,
    });
  assert.equal((await settle()).length, 3);
  await ctx.restart();
  assert.equal((await api(runner, "/runner/earnings")).items.length, 1);
  await api(runner, "/runner/earnings?runnerId=run_demo_002", null, 403);
  assert.ok((await api(admin, "/admin/finance/ledger")).items.length);
}
test("A11 TEST 订单、事件、恢复和金额核对", async (t) => {
  const ctx = await require("./workbench_server").setup(t);
  assert.equal((await fetch(new URL("/readyz", ctx.url()))).status, 200);
  await exercise(t, ctx);
  const dir = temp(t);
  await assert.rejects(() => backup(__dirname, 1, ctx.schema));
  await ctx.pool.query("CREATE TABLE audit_snapshot(amount_fen bigint)");
  await ctx.pool.query("INSERT INTO audit_snapshot VALUES (9007199254740993)");
  const old = await backup(dir, 1, ctx.schema),
    file = await backup(dir, 1, ctx.schema);
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(old + ".manifest.json"));
  await ctx.pool.query("INSERT INTO audit_snapshot VALUES (1)");
  const report = drill(file, ctx.schema);
  assert.equal(report.ok, true);
  assert.match(
    report.source.find((line) => line.includes("audit_snapshot")),
    /9007199254740993/,
  );
  const manifest = file + ".manifest.json",
    original = fs.readFileSync(manifest);
  fs.appendFileSync(manifest, " ");
  assert.throws(() => drill(file, ctx.schema), /CHECKSUM/);
  fs.writeFileSync(manifest, original);
  fs.appendFileSync(file, "x");
  assert.throws(() => drill(file, ctx.schema), /CHECKSUM/);
});
async function verifiedClient(t, port, instanceId, probe = "/readyz") {
  const base = "http://127.0.0.1:" + port;
  const http = require("node:http");
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
  t.after(() => agent?.destroy());
  async function request(path, options = {}) {
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        base + path,
        { ...options, agent, signal: AbortSignal.timeout(10000) },
        resolve,
      );
      req.on("error", reject);
      req.end(options.body);
    });
    res.setEncoding("utf8");
    let text = "";
    for await (const chunk of res) text += chunk;
    assert.equal(res.headers["x-instance-id"], instanceId);
    return { status: res.statusCode, json: () => JSON.parse(text) };
  }

  // Verify both connections used for concurrent payment callbacks before any writes.
  const probes = await Promise.all([request(probe), request(probe)]);
  for (const res of probes) assert.equal(res.status, 200);
  agent.createConnection = () => {
    throw Error("INSTANCE_CONNECTION_LOST");
  };
  return request;
}
if (live)
  test("A11 本机专库一次性验收", async (t) => {
    const { port } = testConfig(),
      pool = createPool(),
      db = require("../dal").createDal(pool);
    t.after(() => pool.end());
    assert.equal((await db.one("SELECT count(*) FROM orders")).count, "0");
    let request, instanceId;
    async function api(
      token,
      p,
      body,
      status = 200,
      method = body ? "POST" : "GET",
    ) {
      const r = await request("/api/v1" + p, {
        method,
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "idempotency-key": randomUUID(),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const result = await r.json();
      assert.equal(r.status, status, p + " " + result.code);
      return result.data;
    }
    const { fork } = require("node:child_process"),
      { once } = require("node:events");
    const fd = fs.openSync(process.env.A11_LOG, "wx", 0o600);
    const supervisor = fork(require.resolve("../../deploy/supervise"), [], {
      stdio: ["ignore", fd, fd, "ipc"],
    });
    fs.closeSync(fd);
    t.after(async () => {
      if (supervisor.exitCode === null && !supervisor.signalCode) {
        const done = once(supervisor, "exit");
        supervisor.kill();
        await done;
      }
    });
    const next = () =>
      once(supervisor, "message", { signal: AbortSignal.timeout(10000) });
    async function ready(msg) {
      assert.equal(msg.event, "listening");
      assert.ok(msg.instanceId);
      instanceId = msg.instanceId;
      request = await verifiedClient(t, port, instanceId);
    }
    const [first] = await next();
    await ready(first);
    async function restart() {
      const restarted = next();
      supervisor.send({ event: "kill", instanceId });
      const [second] = await restarted;
      assert.notEqual(second.pid, first.pid);
      assert.notEqual(second.instanceId, instanceId);
      await ready(second);
    }
    await exercise(t, { api, db, restart });
    const report = await monitor(
      pool,
      port,
      process.env.A11_LOG,
      process.env.A11_LOG + ".alerts",
    );
    assert.ok(report.exceptions >= 1);
    assert.ok(report.alerts.includes("exceptions"));
    assert.deepEqual(
      JSON.parse(
        fs
          .readFileSync(process.env.A11_LOG + ".alerts", "utf8")
          .trim()
          .split("\n")
          .at(-1),
      ),
      report,
    );
    console.log(report);
  });
test("A11 连接错误分类与生产锁", () => {
  const { unavailable } = require("../../deploy/probes");
  for (const code of [
    "3D000",
    "28P01",
    "28000",
    "08001",
    "08003",
    "08004",
    "08006",
    "57P01",
    "ECONNREFUSED",
  ])
    assert.ok(unavailable({ code }));
  for (const message of [
    'database "missing" does not exist',
    "password authentication failed",
    "Connection terminated unexpectedly",
    "timeout exceeded when trying to connect",
  ])
    assert.ok(unavailable({ message }));
  assert.equal(unavailable({ code: "23505" }), false);
  assert.throws(
    () =>
      validate({
        APP_ENV: "prod",
        DATABASE_URL: "postgresql://app:" + randomUUID() + "@db.invalid/prod",
        PGSSLMODE: "verify-full",
        PGSSLROOTCERT: "/ca",
        H404_PAYMENT_PROVIDER: "wechatpay",
        H404_SESSION_SECRET: randomUUID(),
        H404_PROD_UNLOCK: randomUUID(),
      }),
    /PROD_LOCKED/,
  );
});
test("A11 重复迁移与校验和漂移拒绝", async (t) => {
  const { pool } = await isolated(t, { empty: true });
  const { migrateTest } = require("../../deploy/deploy");
  const { check } = require("../../deploy/probes");
  const first = await migrateTest(pool);
  assert.equal(first.length, 27);
  assert.ok(first.every((r) => r.status === "migrated"));
  assert.ok((await migrateTest(pool)).every((r) => r.status === "applied"));
  await pool.query(
    "UPDATE schema_migrations SET checksum=repeat('0',64) WHERE version='0001_init'",
  );
  await assert.rejects(migrateTest(pool), /CHECKSUM_MISMATCH/);
  assert.equal(await check(pool, "/readyz"), false);
});

test("A11 端口冲突拒绝启动，监督器仅转发监听实例", async (t) => {
  const { once } = require("node:events"),
    { fork } = require("node:child_process");
  const occupied = require("node:http").createServer((req, res) =>
    res.end("ok"),
  );
  occupied.listen(0, "127.0.0.1");
  await once(occupied, "listening");
  t.after(() => occupied.close());
  const port = occupied.address().port;
  const env = require("node:util").parseEnv(
    fs.readFileSync(
      path.join(__dirname, "../../deploy/env/test.env.example"),
      "utf8",
    ),
  );
  env.DATABASE_URL = env.DATABASE_URL.replace("REPLACE_ME", randomUUID());
  env.H404_MOCK_PORT = String(port);
  function launch() {
    const child = fork(require.resolve("../../deploy/supervise"), [], {
      env,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    t.after(async () => {
      if (child.exitCode === null && !child.signalCode) {
        const done = once(child, "exit");
        child.kill();
        await done;
      }
    });
    return child;
  }
  const next = async (child) =>
    (await once(child, "message", { signal: AbortSignal.timeout(10000) }))[0];
  await assert.rejects(verifiedClient(t, port, randomUUID()), {
    code: "ERR_ASSERTION",
  });
  const failed = launch(),
    done = once(failed, "exit");
  assert.equal((await next(failed)).event, "startup_failed");
  assert.equal((await done)[0], 1);
  await new Promise((resolve) => occupied.close(resolve));
  const supervisor = launch();
  async function verify(msg) {
    assert.equal(msg.event, "listening");
    assert.ok(msg.instanceId);
    const r = await fetch("http://127.0.0.1:" + port + "/healthz", {
      redirect: "error",
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-instance-id"), msg.instanceId);
    await r.text();
  }
  const first = await next(supervisor);
  await verify(first);
  const read = await verifiedClient(t, port, first.instanceId, "/healthz");
  assert.equal((await read("/healthz")).status, 200);
  const restarted = next(supervisor);
  supervisor.send({ event: "kill", instanceId: first.instanceId });
  const second = await restarted;
  assert.notEqual(second.instanceId, first.instanceId);
  await verify(second);
});
