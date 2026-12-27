"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");

const { isolated } = require("./isolated");
const { createOrderPersistence } = require("../pg_orders");
const { createAdapter } = require("../payment");
const { verifyTlsEndpoint, verifyPgTlsEndpoint } = require("../../deploy/tls_verify");
const { backup, target, pg, totals } = require("../../deploy/backup");
const {
  createDigestRecord,
  verifyIndependentDigest,
  captureOrderSnapshot,
  catchUpAndReconcile,
} = require("../../deploy/backup_catchup");
const { maskPhone, redactText, redactObject, containsSensitiveLeak } = require("../../deploy/redact");
const { log: probeLog } = require("../../deploy/probes");

function mkTmp(t, prefix = "c06-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function generateLocalTestPki(dir) {
  const run = (args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  // 1. Trusted local Test CA
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", "ca.key", "-out", "ca.pem", "-days", "30",
    "-subj", "/CN=H404-Local-Test-CA"]);
  // 2. Untrusted CA
  run(["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", "untrusted-ca.key", "-out", "untrusted-ca.pem", "-days", "30",
    "-subj", "/CN=H404-Untrusted-CA"]);

  // Minimal CA database for issuing expired & valid certs with SANs
  fs.writeFileSync(path.join(dir, "index.txt"), "");
  fs.writeFileSync(path.join(dir, "serial"), "1000\n");
  fs.mkdirSync(path.join(dir, "newcerts"));
  fs.writeFileSync(
    path.join(dir, "ca.cnf"),
    [
      "[ca]",
      "default_ca = CA_default",
      "[CA_default]",
      "dir = " + dir,
      "database = $dir/index.txt",
      "new_certs_dir = $dir/newcerts",
      "serial = $dir/serial",
      "certificate = $dir/ca.pem",
      "private_key = $dir/ca.key",
      "default_md = sha256",
      "policy = policy_any",
      "copy_extensions = copy",
      "unique_subject = no",
      "[policy_any]",
      "commonName = supplied",
    ].join("\n") + "\n"
  );

  const issueWithCa = (name, cn, san, startEnd) => {
    const ext = path.join(dir, name + ".ext");
    fs.writeFileSync(ext, "subjectAltName=" + san + "\n");
    run(["req", "-newkey", "rsa:2048", "-nodes",
      "-keyout", name + ".key", "-out", name + ".csr",
      "-subj", "/CN=" + cn, "-addext", "subjectAltName=" + san]);
    run(["ca", "-batch", "-config", "ca.cnf",
      ...(startEnd || ["-days", "30"]),
      "-in", name + ".csr", "-out", name + ".crt"]);
  };

  issueWithCa("valid", "localhost", "DNS:localhost,IP:127.0.0.1");
  issueWithCa("wronghost", "wrong.example.test", "DNS:wrong.example.test");
  issueWithCa("expired", "localhost", "DNS:localhost,IP:127.0.0.1", [
    "-startdate", "20200101000000Z",
    "-enddate", "20210101000000Z",
  ]);

  // Untrusted-CA signed cert for localhost
  run(["req", "-newkey", "rsa:2048", "-nodes",
    "-keyout", "untrusted.key", "-out", "untrusted.csr",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"]);
  fs.writeFileSync(path.join(dir, "untrusted.ext"), "subjectAltName=DNS:localhost,IP:127.0.0.1\n");
  run(["x509", "-req", "-in", "untrusted.csr",
    "-CA", "untrusted-ca.pem", "-CAkey", "untrusted-ca.key", "-CAcreateserial",
    "-out", "untrusted.crt", "-days", "30", "-extfile", "untrusted.ext"]);

  return {
    caPath: path.join(dir, "ca.pem"),
    untrustedCaPath: path.join(dir, "untrusted-ca.pem"),
    cert: (name) => ({
      cert: fs.readFileSync(path.join(dir, name + ".crt")),
      key: fs.readFileSync(path.join(dir, name + ".key")),
    }),
  };
}

function startHttps(t, creds) {
  return new Promise((resolve, reject) => {
    const server = https.createServer(creds, (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      t.after(() => new Promise((r) => server.close(r)));
      resolve(server.address().port);
    });
  });
}

test("C06 Blocker 1 (Local Test CA only): loopback HTTPS TLS verifies valid cert and rejects expired/wrong-host/untrusted-CA", async (t) => {
  const dir = mkTmp(t, "c06-tls-");
  const pki = generateLocalTestPki(dir);

  const validPort = await startHttps(t, pki.cert("valid"));
  const wrongPort = await startHttps(t, pki.cert("wronghost"));
  const expiredPort = await startHttps(t, pki.cert("expired"));
  const untrustedPort = await startHttps(t, pki.cert("untrusted"));

  // 1. Valid local test CA cert -> PASS
  const ok = await verifyTlsEndpoint({
    host: "127.0.0.1",
    port: validPort,
    servername: "localhost",
    caPath: pki.caPath,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.localTestOnly, true);
  assert.match(ok.protocol, /^TLSv1.[23]$/);

  // 2. Wrong hostname -> REJECT
  await assert.rejects(
    verifyTlsEndpoint({ host: "127.0.0.1", port: wrongPort, servername: "localhost", caPath: pki.caPath }),
    (err) => err.code === "ERR_TLS_CERT_ALTNAME_INVALID" || /altnames|hostname/i.test(err.message)
  );

  // 3. Expired cert -> REJECT
  await assert.rejects(
    verifyTlsEndpoint({ host: "127.0.0.1", port: expiredPort, servername: "localhost", caPath: pki.caPath }),
    (err) => err.code === "CERT_HAS_EXPIRED" || /expired/i.test(err.message)
  );

  // 4. Untrusted CA -> REJECT
  await assert.rejects(
    verifyTlsEndpoint({ host: "127.0.0.1", port: untrustedPort, servername: "localhost", caPath: pki.caPath }),
    (err) => /SELF_SIGNED|UNABLE_TO_VERIFY|CERT_UNTRUSTED/i.test(err.code || err.message)
  );

  // 5. Disabled TLS verification or non-loopback target -> REJECT
  await assert.rejects(
    () => Promise.resolve().then(() => verifyTlsEndpoint({
      host: "127.0.0.1", port: validPort, servername: "localhost", caPath: pki.caPath,
      env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    })),
    /INVALID_DEPLOY_CONFIG|TLS_VERIFY_DISABLED_FORBIDDEN/
  );
  await assert.rejects(
    () => Promise.resolve().then(() => verifyTlsEndpoint({
      host: "api.example.com", port: 443, servername: "api.example.com", caPath: pki.caPath,
    })),
    /PROD_LOCKED_NON_LOOPBACK_TLS_TARGET/
  );

  // 6. Optional real local PG 17.12 TLS handshake check (when runner supplies PG TLS port + CA)
  if (process.env.H404_C06_PG_TLS_PORT && process.env.H404_C06_PG_TLS_CA) {
    const pgPort = Number(process.env.H404_C06_PG_TLS_PORT);
    const pgCa = process.env.H404_C06_PG_TLS_CA;
    const pgOk = await verifyPgTlsEndpoint({
      host: "127.0.0.1",
      port: pgPort,
      servername: "localhost",
      caPath: pgCa,
    });
    assert.equal(pgOk.ok, true);
    assert.match(pgOk.protocol, /^TLSv1.[23]$/);
    // Wrong hostname against real PG TLS -> REJECT
    await assert.rejects(
      verifyPgTlsEndpoint({ host: "127.0.0.1", port: pgPort, servername: "wrong.example.test", caPath: pgCa }),
      (err) => err.code === "ERR_TLS_CERT_ALTNAME_INVALID" || /altnames|hostname/i.test(err.message)
    );
    // Untrusted CA against real PG TLS -> REJECT
    await assert.rejects(
      verifyPgTlsEndpoint({ host: "127.0.0.1", port: pgPort, servername: "localhost", caPath: pki.untrustedCaPath }),
      (err) => /SELF_SIGNED|UNABLE_TO_VERIFY|CERT_UNTRUSTED/i.test(err.code || err.message)
    );
  }
});

test("C06 Sensitive data masking & probe log hygiene", () => {
  assert.equal(maskPhone("联系13812345678谢谢"), "联系138****5678谢谢");
  const raw = {
    authorization: "Bearer secret_token_12345678",
    contactPhone: "13987654321",
    roomNo: "312",
    bedLabel: "上铺",
    deliveryCode: "654321",
    pickupCode: "P1001",
    nested: {
      databaseUrl: "postgresql://h404:SuperSecret99@127.0.0.1:5432/h404_test",
      note: "call 13600001111 with Bearer abcdef123456",
    },
  };
  const redacted = redactObject(raw);
  const serialized = JSON.stringify(redacted);
  assert.equal(containsSensitiveLeak(serialized), false);
  assert.equal(redacted.authorization, "[REDACTED]");
  assert.equal(redacted.contactPhone, "139****4321");
  assert.equal(redacted.roomNo, "[REDACTED]");
  assert.equal(redacted.deliveryCode, "[REDACTED]");
  assert.equal(redacted.pickupCode, "[REDACTED]");
  assert.ok(!serialized.includes("SuperSecret99"));
  assert.ok(!serialized.includes("secret_token_12345678"));
  assert.equal(containsSensitiveLeak(redactText("-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----")), false);

  // Verify probes.log emits only safe structured fields
  const logs = [];
  const origLog = console.log;
  console.log = (line) => logs.push(line);
  try {
    const handlers = {};
    const fakeRes = {
      statusCode: 200,
      setHeader() {},
      once(ev, fn) { handlers[ev] = fn; },
    };
    probeLog(fakeRes, { totalCount: 5, idleCount: 4, waitingCount: 0 });
    handlers.finish();
  } finally {
    console.log = origLog;
  }
  assert.equal(logs.length, 1);
  const entry = JSON.parse(logs[0]);
  assert.deepEqual(Object.keys(entry).sort(), [
    "busy", "connections", "durationMs", "pid", "requestId", "status", "time", "waiting",
  ]);
  assert.equal(containsSensitiveLeak(logs[0]), false);
});

async function setupPersistence(t) {
  process.env.H404_MOCK_FIXTURES = "1";
  const { db, pool, schema } = await isolated(t);
  const persistence = createOrderPersistence({ db, adapter: createAdapter({ env: {} }) });
  await persistence.init();
  return { db, pool, schema, persistence };
}

async function createPaidHotFoodOrder(persistence, suffix, extraItems) {
  const userId = "usr_customer_demo";
  const items = extraItems || [{ skuId: "sku_hot_a_800", quantity: 2 }];
  const quote = await persistence.quote(userId, {
    channel: items[0].skuId.includes("conv") ? "convenience" : "hot_food",
    addressId: "addr_demo_001",
    items,
  }, "req_q_" + suffix);
  const created = await persistence.createOrder({
    userId,
    quoteId: quote.quoteId,
    agreed: true,
    idempotencyKey: "idem_ord_" + suffix,
    requestHash: "hash_ord_" + suffix,
    requestId: "req_ord_" + suffix,
  });
  const orderId = created.body.data.orderId;
  const prep = await persistence.preparePayment({
    userId,
    orderId,
    payChannel: "wechat_mock",
    idempotencyKey: "idem_pay_" + suffix,
    requestHash: "hash_pay_" + suffix,
    requestId: "req_pay_" + suffix,
  });
  await persistence.simulate({
    userId,
    paymentId: prep.body.data.paymentId,
    result: "succeeded",
    requestId: "req_sim_" + suffix,
  });
  return { orderId, paymentId: prep.body.data.paymentId };
}

test("C06 Blocker 2: independent backup digest, isolated full restore, and order-level post-recovery catch-up (idempotent)", async (t) => {
  const { db, pool, schema, persistence } = await setupPersistence(t);
  const backupDir = mkTmp(t, "c06-bak-");

  // T0: create one paid order before backup
  const t0Order = await createPaidHotFoodOrder(persistence, "t0_" + randomUUID().slice(0, 8));

  // Take snapshot backup at T0
  const c = target(schema);
  const dumpFile = await backup(backupDir, 3, schema);
  const independentDigest = createDigestRecord(dumpFile, c);

  // Verify independent digest passes, and tamper/wrong-digest/wrong-source fail
  const verified = verifyIndependentDigest(dumpFile, c, independentDigest);
  assert.equal(verified.ok, true);
  assert.throws(
    () => verifyIndependentDigest(dumpFile, c, { ...independentDigest, dumpSha256: "0".repeat(64) }),
    /INDEPENDENT_DIGEST_MISMATCH/
  );
  assert.throws(
    () => verifyIndependentDigest(dumpFile, { ...c, schema: "h404_pgtest_wrong" }, independentDigest),
    /BACKUP_SOURCE/
  );

  // Post-T0 (T1) transactions on source schema:
  // 1) New paid order + merchant accept/ready + runner claim (unfinished task) + settlement entry
  const t1Order = await createPaidHotFoodOrder(persistence, "t1_" + randomUUID().slice(0, 8));
  const runnerAuth = await persistence.authenticate("mock-runner-run_demo_001");
  const taskRow = await db.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [t1Order.orderId]);
  await persistence.authRoute(
    "POST", "/deliveries/" + taskRow.id + "/claim", {}, runnerAuth, "mock-runner-run_demo_001",
    "req_claim_t1", "idem_claim_t1_" + randomUUID().slice(0, 8), "hash_claim_t1"
  );
  // 2) Standalone membership purchase + activation (entitlement)
  const memP = await persistence.operation(
    { userId: "usr_customer_demo", key: "idem_mem_" + randomUUID().slice(0, 8), hash: "h_mem", requestId: "req_mem" },
    "purchase", "usr_customer_demo", { channel: "convenience", planId: "plan_convenience", agreed: true }, null
  );
  const memPay = await persistence.preparePayment({
    userId: "usr_customer_demo",
    purchaseId: memP.body.data.purchaseId,
    payChannel: "wechat_mock",
    idempotencyKey: "idem_mpay_" + randomUUID().slice(0, 8),
    requestHash: "h_mpay",
    requestId: "req_mpay",
  });
  await persistence.simulate({
    userId: "usr_customer_demo",
    paymentId: memPay.body.data.paymentId,
    result: "succeeded",
    requestId: "req_msim",
  });
  // 3) Refund on T0 order
  await persistence.operation(
    { userId: "usr_customer_demo", key: "idem_ref_" + randomUUID().slice(0, 8), hash: "h_ref", requestId: "req_ref" },
    "refund", "usr_customer_demo", t0Order.orderId, false, false, "恢复点后取消退款"
  );

  const authoritativeT1 = await captureOrderSnapshot(pool);
  assert.ok(authoritativeT1.orders.length >= 2);
  assert.ok(authoritativeT1.refunds.length >= 1);
  assert.ok(authoritativeT1.memberships.length >= 1);
  assert.ok(authoritativeT1.unfinishedTasks.some((x) => x.order_id === t1Order.orderId && x.status === "assigned"));

  // Restore T0 dump into a brand-new isolated schema (real pg_restore)
  const restoreSchema = "h404_pgtest_" + randomUUID().replaceAll("-", "");
  const restoreStart = performance.now();
  const script = pg(c, "pg_restore", ["-f", "-", "--exit-on-error", "--no-owner", "--no-acl", dumpFile]);
  let inCopy = false;
  const mapped = script.split("\n").map((line) => {
    if (inCopy) {
      if (line === "\\.") inCopy = false;
      return line;
    }
    if (/^COPY .* FROM stdin;$/.test(line)) inCopy = true;
    return line.replaceAll(schema, restoreSchema);
  }).join("\n");
  pg(c, "psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-1", "-f", "-"], mapped);
  const restoreMs = Math.round(performance.now() - restoreStart);
  t.after(() => pg(c, "psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-c", "DROP SCHEMA IF EXISTS " + restoreSchema + " CASCADE"]));

  // Verify T0 restore totals match manifest
  const manifest = JSON.parse(fs.readFileSync(dumpFile + ".manifest.json", "utf8"));
  const restoredTotals = totals({ ...c, schema: restoreSchema });
  assert.deepEqual(restoredTotals, manifest);

  // Connect to restored schema and run order-level catch-up reconciliation
  const { createPool } = require("../pool");
  const { createDal } = require("../dal");
  const restoredPool = createPool({ test: true, schema: restoreSchema });
  t.after(() => restoredPool.end());
  const restoredDb = createDal(restoredPool);

  // Replay post-T0 authoritative deltas idempotently from source schema into restored schema (non-superuser safe)
  const replayPostT0 = async () => {
    const syncTable = async (table, conflictCol, immutable = false) => {
      const { rows } = await pool.query(`SELECT * FROM ${table}`);
      for (const row of rows) {
        const cols = Object.keys(row);
        const placeholders = cols.map((_, i) => "$" + (i + 1)).join(",");
        const updates = cols.filter((col) => col !== conflictCol).map((col) => `${col}=EXCLUDED.${col}`).join(",");
        const action = immutable ? "DO NOTHING" : `DO UPDATE SET ${updates}`;
        await restoredPool.query(
          `INSERT INTO ${table}(${cols.join(",")}) VALUES(${placeholders})
           ON CONFLICT (${conflictCol}) ${action}`,
          cols.map((col) => row[col])
        );
      }
    };
    await syncTable("quotes", "id", true);
    await syncTable("orders", "id", false);
    await syncTable("merchant_orders", "id", false);
    await syncTable("order_items", "id", true);
    await syncTable("membership_purchases", "id", false);
    await syncTable("memberships", "id", false);
    await syncTable("payments", "id", false);
    await syncTable("refunds", "id", false);
    await syncTable("runner_trips", "id", false);
    await syncTable("delivery_tasks", "id", false);
    await syncTable("delivery_items", "id", false);
    await syncTable("settlement_entries", "settlement_key", true);
  };

  // First catch-up run
  const firstRun = await catchUpAndReconcile(restoredPool, authoritativeT1, replayPostT0);
  assert.equal(firstRun.ok, true);
  assert.equal(firstRun.remainingGaps, 0);
  assert.ok(firstRun.beforeDiffCounts.orders.missing >= 1);
  assert.ok(firstRun.beforeDiffCounts.refunds.missing >= 1);
  assert.ok(firstRun.beforeDiffCounts.memberships.missing >= 1);
  assert.ok(firstRun.beforeDiffCounts.unfinishedTasks.missing >= 1);

  // Second catch-up run (idempotency: 0 duplicates, 0 gaps)
  const secondRun = await catchUpAndReconcile(restoredPool, authoritativeT1, replayPostT0);
  assert.equal(secondRun.ok, true);
  assert.equal(secondRun.remainingGaps, 0);
  assert.equal(secondRun.beforeDiffCounts.orders.missing, 0);
  assert.equal(secondRun.beforeDiffCounts.payments.missing, 0);
  assert.equal(secondRun.beforeDiffCounts.refunds.missing, 0);
  assert.equal(secondRun.beforeDiffCounts.settlements.missing, 0);
  assert.ok(restoreMs >= 0);
  // Ensure restoredDb is live
  const countCheck = await restoredDb.one("SELECT count(*)::int AS n FROM orders");
  assert.equal(countCheck.n, authoritativeT1.orders.length);
});

test("C06 Blocker 3: deny-by-default ops vs funds-approval separation (behind disabled flag), revocation, and audit", async (t) => {
  const { db, persistence } = await setupPersistence(t);

  // Create 3 isolated test admins: ops, finance, and unassigned (none)
  const hash = (tok) => createHash("sha256").update(tok).digest("hex");
  const createAdmin = async (userId, token) => {
    const roleId = "role_" + userId;
    await db.query("INSERT INTO users(id,status) VALUES($1,'active') ON CONFLICT DO NOTHING", [userId]);
    await db.query("INSERT INTO user_roles(id,user_id,role,scope_id,active) VALUES($1,$2,'admin',NULL,true)", [roleId, userId]);
    await db.query(
      `INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at)
       VALUES($1,$2,'mock','mock',true,now()+interval '1 day')`,
      [hash(token), roleId]
    );
    return persistence.authenticate(token);
  };

  const opsTok = "mock-admin-ops-" + randomUUID().slice(0, 8);
  const finTok = "mock-admin-fin-" + randomUUID().slice(0, 8);
  const noneTok = "mock-admin-none-" + randomUUID().slice(0, 8);
  const opsAuth = await createAdmin("adm_ops_c06", opsTok);
  const finAuth = await createAdmin("adm_fin_c06", finTok);
  const noneAuth = await createAdmin("adm_none_c06", noneTok);

  // Create a paid order (mer_hot_a is auto-accept, so refund enters pending_review for admin approval)
  const ord = await createPaidHotFoodOrder(persistence, "rbac_" + randomUUID().slice(0, 8));
  const refRes = await persistence.operation(
    { userId: "usr_customer_demo", key: "idem_rref_" + randomUUID().slice(0, 8), hash: "h_rref", requestId: "req_rref" },
    "refund", "usr_customer_demo", ord.orderId, false, false, "申请人工审核退款"
  );
  const refundId = refRes.body.data.refundId;

  // Enable separation flag ONLY inside this test; restore in t.after
  const prevFlag = process.env.H404_ADMIN_RBAC_SEPARATION;
  const prevMap = process.env.H404_ADMIN_SCOPE_MAP;
  t.after(() => {
    if (prevFlag === undefined) delete process.env.H404_ADMIN_RBAC_SEPARATION;
    else process.env.H404_ADMIN_RBAC_SEPARATION = prevFlag;
    if (prevMap === undefined) delete process.env.H404_ADMIN_SCOPE_MAP;
    else process.env.H404_ADMIN_SCOPE_MAP = prevMap;
  });
  process.env.H404_ADMIN_RBAC_SEPARATION = "1";
  process.env.H404_ADMIN_SCOPE_MAP = JSON.stringify({
    adm_ops_c06: ["ops_admin"],
    adm_fin_c06: ["finance_approver"],
    adm_none_c06: [],
  });

  // 1. ops_admin CAN perform operations write (exceptions)
  const opsOk = await persistence.management(
    opsAuth, opsTok, "exceptions", new URLSearchParams(),
    { id: ord.orderId, action: "mark", reason: "运营登记异常" },
    "idem_ops_ok_" + randomUUID().slice(0, 8), "h_ops_ok", "req_ops_ok", true
  );
  assert.equal(opsOk.status, 200);

  // 2. ops_admin DENIED on funds-approval (refund approve & finance generate)
  await assert.rejects(
    persistence.operation(
      { userId: opsAuth.userId, key: "idem_ops_deny1_" + randomUUID().slice(0, 8), hash: "h_od1", requestId: "req_od1", auth: opsAuth, token: opsTok },
      "approve", refundId, "越权尝试审批退款", opsAuth.userId
    ),
    (err) => err.code === "ADMIN_SCOPE_DENIED" && err.status === 403
  );
  await assert.rejects(
    persistence.finance(
      opsAuth, opsTok, "generate", new URLSearchParams(),
      { week: "2026-12-21", reason: "越权生成结算单" },
      "idem_ops_deny2_" + randomUUID().slice(0, 8), "h_od2", "req_od2", true
    ),
    (err) => err.code === "ADMIN_SCOPE_DENIED" && err.status === 403
  );

  // 3. finance_approver DENIED on operations write (exceptions)
  await assert.rejects(
    persistence.management(
      finAuth, finTok, "exceptions", new URLSearchParams(),
      { id: ord.orderId, action: "resolve", reason: "越权尝试" },
      "idem_fin_deny_" + randomUUID().slice(0, 8), "h_fd1", "req_fd1", true
    ),
    (err) => err.code === "ADMIN_SCOPE_DENIED" && err.status === 403
  );

  // 4. finance_approver CAN approve refund
  const finOk = await persistence.operation(
    { userId: finAuth.userId, key: "idem_fin_ok_" + randomUUID().slice(0, 8), hash: "h_fok", requestId: "req_fok", auth: finAuth, token: finTok },
    "approve", refundId, "资金审批人核对通过", finAuth.userId
  );
  assert.equal(finOk.status, 200);

  // 5. Unassigned admin (deny-by-default) DENIED both operations and finance
  await assert.rejects(
    persistence.management(
      noneAuth, noneTok, "exceptions", new URLSearchParams(),
      { id: ord.orderId, action: "note", reason: "测试默认拒绝" },
      "idem_none_deny_" + randomUUID().slice(0, 8), "h_nd1", "req_nd1", true
    ),
    (err) => err.code === "ADMIN_SCOPE_DENIED" && err.status === 403
  );

  // 6. Durable denial audit logs recorded for all 4 privilege-escalation attempts
  const deniedAudits = await db.many(
    "SELECT actor_id, action, business_id, after_diff FROM audit_logs WHERE action='admin.rbac_denied' ORDER BY created_at"
  );
  assert.equal(deniedAudits.length, 4);

  // 7. Revocation immediately blocks previously valid token
  await db.query("UPDATE user_roles SET active=false WHERE user_id=$1", ["adm_ops_c06"]);
  await assert.rejects(
    persistence.management(
      opsAuth, opsTok, "exceptions", new URLSearchParams(),
      { id: ord.orderId, action: "note", reason: "撤权后测试" },
      "idem_revoked_" + randomUUID().slice(0, 8), "h_rev", "req_rev", true
    ),
    (err) => err.status === 403 || err.status === 401
  );
});

test("C06 C05-finding fix: runner 5-order cap enforced across separate trips (sequential, concurrent, cross-store) + payout record", async (t) => {
  const { db, persistence } = await setupPersistence(t);

  // Verify tiered payout comparison directly from runner_trip_fee_tiers (without changing fee rules)
  const hotTiers = await db.many(
    "SELECT order_count, reward_fen FROM runner_trip_fee_tiers WHERE channel='hot_food' AND pricing_revision=1 ORDER BY order_count"
  );
  const convTiers = await db.many(
    "SELECT order_count, reward_fen FROM runner_trip_fee_tiers WHERE channel='convenience' AND pricing_revision=1 ORDER BY order_count"
  );
  assert.equal(hotTiers[0].reward_fen * 5, 750);
  assert.equal(hotTiers[4].reward_fen, 450);
  assert.equal(convTiers[0].reward_fen * 5, 600);
  assert.equal(convTiers[4].reward_fen, 350);

  // Create 6 orders for run_demo_001 sequential test (order 0 is a cross-store hot_food order with 2 merchant child orders)
  const seqTaskIds = [];
  for (let i = 0; i < 6; i++) {
    const items = i === 0
      ? [{ skuId: "sku_hot_a_800", quantity: 1 }, { skuId: "sku_hot_b_800", quantity: 1 }]
      : [{ skuId: "sku_hot_a_800", quantity: 2 }];
    const ord = await createPaidHotFoodOrder(persistence, "cap_seq_" + i + "_" + randomUUID().slice(0, 6), items);
    const task = await db.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [ord.orderId]);
    seqTaskIds.push(task.id);
    if (i === 0) {
      const childCount = await db.one("SELECT count(*)::int AS n FROM merchant_orders WHERE order_id=$1", [ord.orderId]);
      assert.equal(childCount.n, 2, "cross-store order has 2 merchant child orders");
    }
  }

  const r1Tok = "mock-runner-run_demo_001";
  const r1Auth = await persistence.authenticate(r1Tok);
  let firstHotTripId = null;
  // Claim 5 tasks one-by-one WITHOUT tripId -> all 5 succeed (cross-store counts as 1 customer parent order)
  for (let i = 0; i < 5; i++) {
    const res = await persistence.authRoute(
      "POST", "/deliveries/" + seqTaskIds[i] + "/claim", {}, r1Auth, r1Tok,
      "req_cap_" + i, "idem_cap_" + i + "_" + randomUUID().slice(0, 6), "h_cap_" + i
    );
    if (i === 1) firstHotTripId = res.tripId;
  }
  const heldR1 = await db.one(
    "SELECT count(DISTINCT order_id)::int AS n FROM delivery_tasks WHERE runner_id='run_demo_001' AND status IN ('assigned','picked_up','delivering','exception')"
  );
  assert.equal(heldR1.n, 5);
  // D04: default single_active_trip merges 5 sequential same-channel claims into 1 trip @ 450 fen
  const openTripsR1 = await db.many(
    "SELECT order_count, reward_fen FROM runner_trips WHERE runner_id='run_demo_001' AND status='open'"
  );
  assert.equal(openTripsR1.length, 1);
  assert.equal(openTripsR1[0].order_count, 5);
  assert.equal(openTripsR1[0].reward_fen, 450);

  // 6th claim WITHOUT tripId -> MUST FAIL with DELIVERY_CAPACITY_EXCEEDED
  await assert.rejects(
    persistence.authRoute(
      "POST", "/deliveries/" + seqTaskIds[5] + "/claim", {}, r1Auth, r1Tok,
      "req_cap_6", "idem_cap_6_" + randomUUID().slice(0, 6), "h_cap_6"
    ),
    (err) => err.code === "DELIVERY_CAPACITY_EXCEEDED"
  );

  // 6th claim WITH existing open tripId -> MUST ALSO FAIL with DELIVERY_CAPACITY_EXCEEDED
  await assert.rejects(
    persistence.authRoute(
      "POST", "/deliveries/" + seqTaskIds[5] + "/claim", { tripId: firstHotTripId }, r1Auth, r1Tok,
      "req_cap_6t", "idem_cap_6t_" + randomUUID().slice(0, 6), "h_cap_6t"
    ),
    (err) => err.code === "DELIVERY_CAPACITY_EXCEEDED"
  );

  // Concurrency test: run_demo_002 fires 8 concurrent single-task claims without tripId -> exactly 5 succeed
  const concTaskIds = [];
  for (let i = 0; i < 8; i++) {
    const ord = await createPaidHotFoodOrder(persistence, "cap_conc_" + i + "_" + randomUUID().slice(0, 6));
    const task = await db.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [ord.orderId]);
    concTaskIds.push(task.id);
  }
  const r2Tok = "mock-runner-run_demo_002";
  const r2Auth = await persistence.authenticate(r2Tok);
  const results = await Promise.allSettled(
    concTaskIds.map((tid, idx) =>
      persistence.authRoute(
        "POST", "/deliveries/" + tid + "/claim", {}, r2Auth, r2Tok,
        "req_cc_" + idx, "idem_cc_" + idx + "_" + randomUUID().slice(0, 6), "h_cc_" + idx
      )
    )
  );
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  const capRejected = results.filter((r) => r.status === "rejected" && r.reason?.code === "DELIVERY_CAPACITY_EXCEEDED").length;
  assert.equal(okCount, 5);
  assert.equal(capRejected, 3);
  const heldR2 = await db.one(
    "SELECT count(DISTINCT order_id)::int AS n FROM delivery_tasks WHERE runner_id='run_demo_002' AND status IN ('assigned','picked_up','delivering','exception')"
  );
  assert.equal(heldR2.n, 5);
  const openTripsR2 = await db.many(
    "SELECT order_count, reward_fen FROM runner_trips WHERE runner_id='run_demo_002' AND status='open'"
  );
  assert.equal(openTripsR2.length, 1);
  assert.equal(openTripsR2[0].order_count, 5);
  assert.equal(openTripsR2[0].reward_fen, 450);
});
