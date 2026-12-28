'use strict';
/**
 * D06 Cloud/Env Readiness: Backup & Restore Drill, Offline TLS & Deploy Config,
 * PostgreSQL Least-Privilege & 4-Role RBAC Separation, and Integrity Guard.
 *
 * Environment: real local isolated PostgreSQL 17.12 (loopback 127.0.0.1 only).
 * Unverified (not tested here): real cloud server, real domain CA TLS,
 * off-site cloud backup storage, real human RBAC account assignment.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { execFileSync } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { tokens } = require('../b-notify/tests/helpers');
const { localOnly, simulationOnly } = require('../db/runtime');
const deployConfig = require('../deploy/config');
const tlsVerify = require('../deploy/tls_verify');
const { assertMigrationIntegrity } = require('./migration_integrity');

const ROOT = path.resolve(__dirname, '../..');
const PG_BIN_FALLBACK = '/tmp/h404-c02-pg/extract/usr/lib/postgresql/17/bin';

function resolvePgTool(tool) {
  const candidate = path.join(PG_BIN_FALLBACK, tool);
  if (fs.existsSync(candidate)) return candidate;
  return tool;
}

function parsePgUrl() {
  const raw = process.env.H404_PG_TEST_DATABASE_URL || '';
  assert.match(raw, /@127\.0\.0\.1:\d+\/h404_pgtest_[a-z0-9_]+$/);
  const u = new URL(raw);
  return {
    host: u.hostname,
    port: u.port || '5432',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
  };
}

function runPgTool(conn, tool, args, input) {
  return execFileSync(
    resolvePgTool(tool),
    [
      '-w',
      '-h', conn.host,
      '-p', conn.port,
      '-U', conn.user,
      ...(tool === 'pg_restore' && args.includes('-f') ? [] : ['-d', conn.database]),
      ...args,
    ],
    {
      env: { ...process.env, PGPASSWORD: conn.password },
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  ).toString('utf8');
}

async function fixture(t) {
  parsePgUrl();
  const s = await setup(t);
  const { api, db } = s;

  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'd06-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined && opts.key !== null) {
      headers['idempotency-key'] = opts.key || randomUUID();
    }
    const res = await fetch(s.url() + p, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  }

  async function login(role, actorId) {
    return (await api(null, '/auth/workbench', { role, actorId })).token;
  }

  async function createPaidOrder(items, channel = 'hot_food', extra = {}) {
    const quote = await api(tokens.customer, '/checkout/quote', {
      channel,
      addressId: 'addr_demo_001',
      items,
      ...extra,
    });
    const created = await api(tokens.customer, '/orders', {
      quoteId: quote.quoteId,
      remark: 'D06演练订单',
      agreed: true,
    });
    const { paymentId } = await api(tokens.customer, '/orders/' + created.orderId + '/pay', {
      payChannel: 'wechat_mock',
    });
    await api(tokens.customer, '/mock/payments/' + paymentId + '/succeed', {});
    return { ...created, quote };
  }

  async function readyOrder(orderId) {
    const stores = await db.many(
      'SELECT id, merchant_id, kitchen_status, pickup_code FROM merchant_orders WHERE order_id=$1 ORDER BY id',
      [orderId],
    );
    for (const st of stores) {
      const mToken = 'mock-merchant-' + st.merchant_id;
      if (st.kitchen_status === 'pending') {
        await api(mToken, '/merchant/orders/' + st.id + '/accept', {});
      }
      const cur = await db.one('SELECT kitchen_status FROM merchant_orders WHERE id=$1', [st.id]);
      if (cur.kitchen_status === 'accepted') {
        await api(mToken, '/merchant/orders/' + st.id + '/ready', {});
      }
    }
    const task = await db.one('SELECT id, channel FROM delivery_tasks WHERE order_id=$1', [orderId]);
    const { order_no: orderNo } = await db.one('SELECT order_no FROM orders WHERE id=$1', [orderId]);
    return { taskId: task.id, orderNo, channel: task.channel, stores };
  }

  return { ...s, api, db, raw, login, createPaidOrder, readyOrder };
}

test('D06-1: real local PG 17.12 pg_dump / pg_restore drill verifies 100% row counts, fen sums, and table SHA-256', async t => {
  const f = await fixture(t);
  const conn = parsePgUrl();
  const adminToken = await f.login('admin', 'adm_demo');
  const runnerToken = await f.login('runner', 'run_demo_001');

  // 1. Populate real data: hot_food cross-store + pass opt-in, convenience order, runner trip, settlement, outbox, audit
  const hotOrder = await f.createPaidOrder(
    [{ skuId: 'sku_hot_a_800', quantity: 1 }, { skuId: 'sku_hot_b_800', quantity: 1 }],
    'hot_food',
    { buyPass: true },
  );
  assert.equal(hotOrder.quote.passFen, 399);
  assert.equal(hotOrder.quote.deliveryFeeFen, 0);

  const convOrder = await f.createPaidOrder(
    [{ skuId: 'sku_conv_test_750', quantity: 1 }],
    'convenience',
  );
  assert.equal(convOrder.quote.deliveryFeeFen, 50);

  const hotReady = await f.readyOrder(hotOrder.orderId);
  await f.readyOrder(convOrder.orderId);

  // Runner claims & completes hot_food cross-store order under single_active_trip
  await f.api(runnerToken, '/deliveries/' + hotReady.taskId + '/claim', {});
  for (const st of hotReady.stores) {
    await f.api(runnerToken, '/deliveries/' + hotReady.taskId + '/pickup', {
      merchantOrderId: st.id,
      orderNo: hotReady.orderNo,
    });
  }
  await f.api(runnerToken, '/deliveries/' + hotReady.taskId + '/depart', {});
  const taskDetail = await f.api(runnerToken, '/deliveries/' + hotReady.taskId);
  const uploadedProof = await f.api(runnerToken, '/uploads/delivery-proof', {
    taskId: hotReady.taskId,
    contentType: 'image/png',
    dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  });
  await f.api(
    runnerToken,
    '/deliveries/' + hotReady.taskId + '/items/' + taskDetail.items[0].itemId + '/complete',
    { proofPhotoUrl: uploadedProof.proofPhotoUrl },
  );

  // Trigger an explicit after-sales ticket + admin decision audit log entry
  const asTicket = await f.api(tokens.customer, '/orders/' + hotOrder.orderId + '/after-sales', {
    kind: 'missing_item',
    description: 'D06备份演练售后测试',
  });
  await f.api(adminToken, '/admin/after-sales/' + asTicket.ticketId + '/decision', {
    status: 'resolved',
    reason: 'D06备份演练审计留痕',
  });

  // 2. Dump source schema with pg_dump -Fc
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h404-d06-dump-'));
  const dumpFile = path.join(tmpDir, 'd06.dump');
  const restoreSchema = 'h404_d06_restore_' + randomUUID().replaceAll('-', '').slice(0, 16);
  t.after(async () => {
    try {
      await f.db.query('DROP SCHEMA IF EXISTS ' + restoreSchema + ' CASCADE');
    } catch { /* ignore cleanup error */ }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  runPgTool(conn, 'pg_dump', ['--format=custom', '--no-owner', '--no-acl', '-n', f.schema, '-f', dumpFile]);
  const dumpBytes = fs.readFileSync(dumpFile);
  assert.ok(dumpBytes.length > 1024, 'pg_dump artifact must be non-empty');
  const dumpSha256 = createHash('sha256').update(dumpBytes).digest('hex');
  assert.match(dumpSha256, /^[0-9a-f]{64}$/);

  // 3. Restore into brand-new empty schema using pg_restore + psql
  const restoreSql = runPgTool(conn, 'pg_restore', ['-f', '-', '--exit-on-error', '--no-owner', '--no-acl', dumpFile]);
  assert.ok(restoreSql.includes('CREATE SCHEMA ' + f.schema + ';'), 'dump must contain source schema DDL');
  let inCopy = false;
  const remappedSql = restoreSql
    .split('\n')
    .map(line => {
      if (inCopy) {
        if (line === '\\.') inCopy = false;
        return line;
      }
      if (/^COPY .* FROM stdin;$/.test(line)) inCopy = true;
      return line.replaceAll(f.schema, restoreSchema);
    })
    .join('\n');
  runPgTool(conn, 'psql', ['-Xq', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '-'], remappedSql);

  // 4. Verify 100% row counts, integer-fen ledger sums, and canonical SHA-256 table snapshots
  const tables = [
    'orders',
    'merchant_orders',
    'memberships',
    'membership_purchases',
    'runner_trips',
    'delivery_tasks',
    'settlement_entries',
    'outbox_events',
    'audit_logs',
  ];

  async function snapshotSchema(schemaName) {
    const out = { counts: {}, hashes: {}, sums: {} };
    for (const tbl of tables) {
      const c = await f.db.one(`SELECT count(*)::int AS n FROM ${schemaName}.${tbl}`);
      out.counts[tbl] = c.n;
      const rows = await f.db.one(
        `SELECT COALESCE(json_agg(row_to_json(t) ORDER BY row_to_json(t)::text), '[]'::json)::text AS payload FROM ${schemaName}.${tbl} t`,
      );
      out.hashes[tbl] = createHash('sha256').update(rows.payload).digest('hex');
    }
    const orderSums = await f.db.one(
      `SELECT COALESCE(SUM(subtotal_fen),0)::bigint AS goods,
              COALESCE(SUM(delivery_fee_fen),0)::bigint AS delivery,
              COALESCE(SUM(total_fen),0)::bigint AS payable
       FROM ${schemaName}.orders`,
    );
    const ledgerSum = await f.db.one(
      `SELECT COALESCE(SUM(amount_fen),0)::bigint AS total, count(*)::int AS n
       FROM ${schemaName}.settlement_entries`,
    );
    out.sums = {
      ordersGoodsFen: String(orderSums.goods),
      ordersDeliveryFeeFen: String(orderSums.delivery),
      ordersPayableFen: String(orderSums.payable),
      settlementAmountFen: String(ledgerSum.total),
      settlementCount: ledgerSum.n,
    };
    return out;
  }

  const srcSnap = await snapshotSchema(f.schema);
  const dstSnap = await snapshotSchema(restoreSchema);

  for (const tbl of tables) {
    assert.ok(srcSnap.counts[tbl] >= 1, `expected >= 1 row in ${tbl}, got ${srcSnap.counts[tbl]}`);
    assert.equal(dstSnap.counts[tbl], srcSnap.counts[tbl], `row count mismatch for ${tbl}`);
    assert.equal(dstSnap.hashes[tbl], srcSnap.hashes[tbl], `canonical SHA-256 mismatch for ${tbl}`);
  }
  assert.deepEqual(dstSnap.sums, srcSnap.sums, 'integer-fen sums must match 100% after restore');
  assert.ok(Number(dstSnap.sums.ordersPayableFen) > 0);
  assert.ok(dstSnap.sums.settlementCount > 0);
});

test('D06-2: offline TLS 1.2+ enforcement, deploy config secret validation, and PROD_LOCKED guard', async t => {
  // 1. Offline TLS profile checks
  assert.doesNotThrow(() => deployConfig.checkTlsProfile({
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: '/etc/ssl/certs/ca-certificates.crt',
  }));
  for (const badMode of ['disable', 'allow', 'prefer', 'require', 'verify-ca', '', undefined]) {
    assert.throws(
      () => deployConfig.checkTlsProfile({ PGSSLMODE: badMode, PGSSLROOTCERT: '/etc/ssl/ca.pem' }),
      /INVALID_TLS_PROFILE/,
    );
  }
  assert.throws(
    () => deployConfig.checkTlsProfile({
      PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/etc/ssl/ca.pem',
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
    }),
    /INVALID_TLS_PROFILE/,
  );
  for (const badCa of ['', 'relative/ca.pem', '/etc/ssl/../ca.pem', '/etc/REPLACE_ME.pem', '/etc/placeholder.pem']) {
    assert.throws(
      () => deployConfig.checkTlsProfile({ PGSSLMODE: 'verify-full', PGSSLROOTCERT: badCa }),
      /INVALID_TLS_PROFILE/,
    );
  }

  // 2. Deploy config rejects prod startup, placeholder secrets, and live switches
  assert.throws(() => deployConfig.validate({ APP_ENV: 'prod' }), /PROD_LOCKED/);
  assert.throws(() => deployConfig.validate({ NODE_ENV: 'production' }), /PROD_LOCKED/);
  assert.throws(() => deployConfig.testConfig({ APP_ENV: 'dev' }), /TEST_ONLY/);
  const baseValid = {
    APP_ENV: 'test',
    DATABASE_URL: 'postgresql://h404_a11:StrongLocalPass9x!@127.0.0.1:5441/h404_test_a11',
    H404_DB_MODE: 'postgres',
    H404_MOCK_HOST: '127.0.0.1',
    H404_MOCK_PORT: '18111',
    H404_PAYMENT_PROVIDER: 'mock',
    H404_LIVE_PAYMENT_ENABLED: '0',
    H404_LIVE_SETTLEMENT: '0',
    H404_NOTIFICATION_MODE: 'test',
    H404_WECHAT_LOGIN_MODE: 'mock',
    H404_MOCK_FIXTURES: '1',
  };
  assert.deepEqual(deployConfig.validate(baseValid), { database: 'h404_test_a11', port: 18111 });

  for (const badPw of ['REPLACE_ME', 'placeholder', 'changeme', 'password', 'default', '']) {
    assert.throws(
      () => deployConfig.validate({
        ...baseValid,
        DATABASE_URL: `postgresql://h404_a11:${badPw}@127.0.0.1:5441/h404_test_a11`,
      }),
      /INVALID_DEPLOY_CONFIG/,
    );
  }
  assert.throws(
    () => deployConfig.validate({ ...baseValid, H404_LIVE_PAYMENT_ENABLED: '1' }),
    /INVALID_DEPLOY_CONFIG/,
  );
  assert.throws(
    () => deployConfig.validate({ ...baseValid, H404_LIVE_SETTLEMENT: '1' }),
    /INVALID_DEPLOY_CONFIG/,
  );

  // WeChat login profile rejects placeholder secrets, HTTP/LAN URLs, and remains PROD_LOCKED
  assert.throws(() => deployConfig.checkWechatLoginProfile({
    H404_WECHAT_LOGIN_MODE: 'wechat',
    H404_WECHAT_APP_ID: 'REPLACE_ME',
    H404_WECHAT_APP_SECRET: 'REPLACE_ME',
    H404_API_PUBLIC_BASE_URL: 'https://api.h404-campus.cn',
  }), /INVALID_WECHAT_LOGIN_CONFIG/);
  assert.throws(() => deployConfig.checkWechatLoginProfile({
    H404_WECHAT_LOGIN_MODE: 'wechat',
    H404_WECHAT_APP_ID: 'wx1234567890abcdef',
    H404_WECHAT_APP_SECRET: 'sec_valid_secret_val_99',
    H404_API_PUBLIC_BASE_URL: 'http://127.0.0.1:18080',
  }), /INVALID_WECHAT_LOGIN_CONFIG/);
  assert.throws(() => deployConfig.checkWechatLoginProfile({
    H404_WECHAT_LOGIN_MODE: 'wechat',
    H404_WECHAT_APP_ID: 'wx1234567890abcdef',
    H404_WECHAT_APP_SECRET: 'sec_valid_secret_val_99',
    H404_API_PUBLIC_BASE_URL: 'https://api.h404-campus.cn',
  }), /PROD_LOCKED/);

  // 3. prod.env.example hygiene check
  const prodEnv = fs.readFileSync(path.join(ROOT, 'backend/deploy/env/prod.env.example'), 'utf8');
  assert.match(prodEnv, /^APP_ENV=prod$/m);
  assert.match(prodEnv, /^H404_LIVE_PAYMENT_ENABLED=0$/m);
  assert.match(prodEnv, /^H404_LIVE_SETTLEMENT=0$/m);
  assert.match(prodEnv, /^PGSSLMODE=verify-full$/m);
  assert.match(prodEnv, /^PGSSLROOTCERT=REPLACE_ME$/m);
  assert.match(prodEnv, /^H404_SESSION_SECRET=REPLACE_ME$/m);

  // 4. Real local loopback TLS 1.2+ handshake drill via tls_verify.js
  assert.throws(() => tlsVerify.assertTlsEnvSafe({ NODE_TLS_REJECT_UNAUTHORIZED: '0' }), /INVALID_DEPLOY_CONFIG|TLS_VERIFY_DISABLED_FORBIDDEN/);
  assert.throws(() => tlsVerify.assertTlsEnvSafe({ APP_ENV: 'prod' }), /PROD_LOCKED/);

  const tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h404-d06-tls-'));
  t.after(() => fs.rmSync(tlsDir, { recursive: true, force: true }));
  const keyPath = path.join(tlsDir, 'server.key');
  const certPath = path.join(tlsDir, 'server.crt');
  const wrongCertPath = path.join(tlsDir, 'other.crt');
  const wrongKeyPath = path.join(tlsDir, 'other.key');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '1',
    '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ], { stdio: 'pipe' });
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', wrongKeyPath, '-out', wrongCertPath, '-days', '1',
    '-subj', '/CN=untrusted.local',
  ], { stdio: 'pipe' });

  // Non-loopback host rejected even offline
  assert.throws(
    () => tlsVerify.verifyTlsEndpoint({ host: '198.51.100.10', port: 443, caPath: certPath }),
    /PROD_LOCKED_NON_LOOPBACK_TLS_TARGET/,
  );

  const server = tls.createServer({
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    minVersion: 'TLSv1.2',
  }, sock => sock.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  // Valid TLS 1.2+ with trusted local CA succeeds
  const ok = await tlsVerify.verifyTlsEndpoint({ host: '127.0.0.1', port, servername: 'localhost', caPath: certPath });
  assert.equal(ok.ok, true);
  assert.equal(ok.localTestOnly, true);
  assert.match(ok.protocol, /^TLSv1\.[23]$/);

  // Untrusted CA is rejected
  await assert.rejects(
    () => tlsVerify.verifyTlsEndpoint({ host: '127.0.0.1', port, servername: 'localhost', caPath: wrongCertPath }),
  );
  // Hostname mismatch is rejected
  await assert.rejects(
    () => tlsVerify.verifyTlsEndpoint({ host: '127.0.0.1', port, servername: 'wrong.example', caPath: certPath }),
  );
});

test('D06-3: PostgreSQL least-privilege app role and 4-role API RBAC isolation', async t => {
  const f = await fixture(t);

  // 1. DB role least-privilege verification
  const role = await f.db.one(
    `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls
     FROM pg_roles WHERE rolname = current_user`,
  );
  assert.equal(role.rolsuper, false, 'app PG role must NOT be superuser');
  assert.equal(role.rolcreaterole, false, 'app PG role must NOT have CREATEROLE');
  assert.equal(role.rolcreatedb, false, 'app PG role must NOT have CREATEDB');
  assert.equal(role.rolbypassrls, false, 'app PG role must NOT have BYPASSRLS');

  // Privileged operations must fail with PostgreSQL insufficient_privilege (42501)
  await assert.rejects(
    () => f.db.query('CREATE ROLE h404_illegal_role'),
    err => err && err.code === '42501',
  );
  await assert.rejects(
    () => f.db.query('SELECT rolname FROM pg_authid LIMIT 1'),
    err => err && err.code === '42501',
  );

  // 2. API 4-role RBAC isolation across customer / merchant A / merchant B / runner 1 / runner 2 / admin
  const adminToken = await f.login('admin', 'adm_demo');
  const merA = await f.login('merchant', 'mer_hot_a');
  const merB = await f.login('merchant', 'mer_hot_b');
  const run1 = await f.login('runner', 'run_demo_001');
  const run2 = await f.login('runner', 'run_demo_002');

  await f.api(merB, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');
  const order = await f.createPaidOrder(
    [{ skuId: 'sku_hot_a_800', quantity: 1 }, { skuId: 'sku_hot_b_800', quantity: 1 }],
    'hot_food',
  );
  const mRows = await f.db.many(
    'SELECT id, merchant_id FROM merchant_orders WHERE order_id=$1 ORDER BY merchant_id',
    [order.orderId],
  );
  const rowB = mRows.find(r => r.merchant_id === 'mer_hot_b');
  assert.ok(rowB);

  // Unauthenticated -> 401
  for (const p of ['/orders', '/merchant/orders', '/deliveries/available', '/admin/orders']) {
    const res = await f.raw(null, p);
    assert.equal(res.status, 401, `unauthenticated ${p} must return 401`);
  }

  // Customer -> 403 on merchant / runner / admin
  for (const p of ['/merchant/orders', '/deliveries/available', '/admin/orders', '/admin/finance/ledger', '/admin/audit']) {
    const res = await f.raw(tokens.customer, p);
    assert.ok([403, 404].includes(res.status), `customer ${p} must be denied (403/404), got ${res.status}`);
  }

  // Merchant A -> 403 on admin, runner, and Merchant B's order; zero student PII in own order list
  for (const p of ['/admin/orders', '/admin/finance/ledger', '/admin/audit', '/deliveries/available']) {
    const res = await f.raw(merA, p);
    assert.ok([403, 404].includes(res.status), `merchant ${p} must be denied (403/404), got ${res.status}`);
  }
  const crossMer = await f.raw(merA, '/merchant/orders/' + rowB.id + '/accept', {});
  assert.equal(crossMer.status, 403, 'merchant A must not accept merchant B order');
  const merAList = await f.api(merA, '/merchant/orders');
  assert.doesNotMatch(JSON.stringify(merAList), /roomNo|bedLabel|contactName|contactPhone|deliveryCode/i);

  // Runner 1 claims task; Runner 2 cannot view Runner 1's claimed task PII; Runners cannot access admin/merchant
  const ready = await f.readyOrder(order.orderId);
  await f.api(run1, '/deliveries/' + ready.taskId + '/claim', {});
  for (const p of ['/admin/orders', '/admin/audit', '/merchant/orders']) {
    const res = await f.raw(run1, p);
    assert.ok([403, 404].includes(res.status), `runner ${p} must be denied (403/404), got ${res.status}`);
  }
  const otherRunnerView = await f.raw(run2, '/deliveries/' + ready.taskId);
  assert.equal(otherRunnerView.status, 403, 'runner 2 must not view runner 1 claimed delivery PII');

  // Admin can read audit & ledger, and tamper methods (DELETE/PUT) are rejected
  const auditOk = await f.raw(adminToken, '/admin/audit');
  assert.equal(auditOk.status, 200);
  const delAudit = await f.raw(adminToken, '/admin/audit', undefined, { method: 'DELETE' });
  assert.ok([404, 405].includes(delAudit.status), 'DELETE /admin/audit must be rejected');
  const delLedger = await f.raw(adminToken, '/admin/finance/ledger', undefined, { method: 'DELETE' });
  assert.ok([404, 405].includes(delLedger.status), 'DELETE /admin/finance/ledger must be rejected');
});

test('D06-4: migration integrity against feat/d05-closeout, protected files untouched, PROD_LOCKED active', () => {
  const mig = assertMigrationIntegrity({ root: ROOT, baselineRef: '99e54fbeff312711676e71661178725af72f847f' });
  assert.equal(mig.baselineCount, 24);
  assert.equal(mig.currentCount, 28);
  assert.deepEqual(mig.addedFiles, ['0025_delivery_photo_and_messages.sql', '0026_workbench_accounts.sql', '0027_order_threads.sql', '0028_display_numbers.sql']);

  for (const rel of ['data/menu.js', 'AGENTS.md', 'docs/DEVELOPMENT_STANDARD.md']) {
    const diff = execFileSync('git', ['diff', '1b5ef96a99b207b07ae676cbdad440402b7b6350', '--', rel], { cwd: ROOT }).toString('utf8');
    assert.equal(diff, '', `protected file ${rel} must not differ from main`);
  }

  assert.throws(() => localOnly({ APP_ENV: 'prod' }), /PROD_LOCKED/);
  assert.throws(() => localOnly({ NODE_ENV: 'production' }), /PROD_LOCKED/);
  assert.throws(() => simulationOnly({ H404_LIVE_PAYMENT_ENABLED: '1' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_LIVE_SETTLEMENT: '1' }), /INVALID_DEPLOY_CONFIG/);
});
