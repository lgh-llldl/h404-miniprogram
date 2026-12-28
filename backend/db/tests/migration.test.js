"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isolated, temporaryFiles, runChild } = require("./isolated");
const { migrate, status } = require("../migrate");
const { seed } = require("../seed");

const baseline = path.join(__dirname, "../migrations/0001_init.sql");

test("空库 status 无副作用，并发 migrate 只执行一次，重跑不改时间戳", async t => {
  const { db, pool, schema } = await isolated(t, { empty: true });
  const files = await status(pool);
  assert.deepEqual(files.map(file => file.version), ["0001_init", "0002_combined_membership", "0003_persistence_guards", "0004_quote_snapshot", "0005_auth", "0006_ledger", "0007_finance_guards", "0008_finance_review", "0009_payable_identity", "0010_payable_review", "0011_reversal_review", "0012_paid_mock_review", "0013_posting_evidence", "0014_balance_plan", "0015_settlement_eligibility", "0016_admin", "0017_snapshot_grants", "0018_outbox", "0019_trip_events", "0020_delivery_transitions", "0021_delivery_resume", "0022_payment_callback_audit", "0023_customer_after_sales", "0024_runner_multi_trip_policy", "0025_delivery_photo_and_messages","0026_workbench_accounts","0027_order_threads","0028_display_numbers"]);
  assert.ok(files.every(file => file.status === "pending"));
  assert.deepEqual(await db.many("SELECT * FROM pg_tables WHERE schemaname = current_schema()"), []);
  const runs = await Promise.all([runChild("migrate", schema), runChild("migrate", schema)]);
  assert.deepEqual(runs.sort(), [files.map(() => "applied"), files.map(() => "migrated")]);
  const history = "SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version";
  const rows = await db.many(history);
  assert.equal(rows.length, files.length);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.version, files[i].version);
    const bytes = await fs.readFile(path.join(__dirname, "../migrations", row.version + ".sql"));
    assert.equal(row.checksum, createHash("sha256").update(bytes).digest("hex"));
    assert.ok(row.applied_at instanceof Date);
  }
  assert.ok((await migrate(pool)).every(row => row.status === "applied"));
  assert.deepEqual(await db.many(history), rows);
  const tables = await db.many("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()");
  assert.ok(tables.length >= 46);
  for (const name of ["orders", "outbox_events", "payments", "entitlement_ledger", "delivery_tasks", "payment_callback_audits", "after_sales_tickets"]) {
    assert.ok(tables.some(row => row.tablename === name), name);
  }
});

test("按编号逐文件提交，失败的 DDL 和版本一起回滚，修复可重跑", async t => {
  const { db, pool } = await isolated(t, { empty: true });
  const dir = await temporaryFiles(t);
  const next = path.join(dir, "0002_probe.sql");
  await fs.writeFile(next, "CREATE TABLE pg01_probe (i int); SELECT 1/0;");
  await assert.rejects(migrate(pool, dir), { code: "22012" });
  assert.deepEqual((await status(pool, dir)).map(row => row.status), ["applied", "pending"]);
  assert.equal((await db.one("SELECT to_regclass('pg01_probe') AS name")).name, null);
  await fs.writeFile(next, "CREATE TABLE pg01_probe (i int);");
  await fs.writeFile(path.join(dir, "0003_fill.sql"), "INSERT INTO pg01_probe VALUES (1);");
  assert.deepEqual((await migrate(pool, dir)).map(row => row.status), ["applied", "migrated", "migrated"]);
  await migrate(pool, dir);
  assert.deepEqual(await db.many("SELECT i FROM pg01_probe"), [{ i: 1 }]);
  await fs.unlink(next);
  await assert.rejects(migrate(pool, dir), /MIGRATION_HISTORY_MISMATCH/);
});

test("变更已应用文件时 status 和 migrate 均拒绝，后续版本未执行", async t => {
  const { pool } = await isolated(t, { empty: true });
  const dir = await temporaryFiles(t);
  await migrate(pool, dir);
  await fs.appendFile(path.join(dir, "0001_init.sql"), "\n");
  await fs.writeFile(path.join(dir, "0002_probe.sql"), "SELECT 1;");
  await assert.rejects(status(pool, dir), /CHECKSUM_MISMATCH 0001_init/);
  await assert.rejects(migrate(pool, dir), /CHECKSUM_MISMATCH 0001_init/);
  assert.equal((await pool.query("SELECT version FROM schema_migrations")).rowCount, 1);
});

test("首次建库在写入版本后报错，建表、种子与版本一并回滚", async t => {
  const { db, pool } = await isolated(t, { empty: true });
  const dir = await temporaryFiles(t);
  const file = path.join(dir, "0001_init.sql");
  const original = await fs.readFile(file, "utf8");
  await fs.writeFile(file, original.replace(/COMMIT;\s*$/, "SELECT 1/0;\nCOMMIT;"));
  await assert.rejects(migrate(pool, dir), { code: "22012" });
  assert.deepEqual(await db.many("SELECT tablename FROM pg_tables WHERE schemaname = current_schema()"), []);
  await fs.writeFile(file, original);
  assert.equal((await migrate(pool, dir))[0].status, "migrated");
});

test("拒绝重复编号和绕过运行器提交的脚本", async t => {
  const { pool } = await isolated(t, { empty: true });
  const dir = await temporaryFiles(t);
  await fs.writeFile(path.join(dir, "0002_a.sql"), "SELECT '--'; /* invalid */ COMMIT;");
  await assert.rejects(migrate(pool, dir), /INVALID_MIGRATION_BODY/);
  await fs.writeFile(path.join(dir, "0002_a.sql"), "SELECT 1;");
  await fs.writeFile(path.join(dir, "0002_b.sql"), "SELECT 2;");
  await assert.rejects(migrate(pool, dir), /INVALID_MIGRATION_NAME/);
});

test("直接通过 SQL 安装的旧占位符不会被静默认领", async t => {
  const { pool, db } = await isolated(t, { empty: true });
  await db.query(await fs.readFile(baseline, "utf8"));
  await assert.rejects(migrate(pool), /CHECKSUM_MISMATCH/);
  assert.equal((await db.one("SELECT checksum FROM schema_migrations")).checksum, "h404-v1.4-0001");
});

test("PG01-11 美元符函数与 DO 块可执行，块外事务控制仍被拒绝", async t => {
  const { db, pool } = await isolated(t, { empty: true });
  const dir = await temporaryFiles(t);
  const file = path.join(dir, "0002_function.sql");
  const valid = `
    CREATE TABLE pg01_probe (i int);
    CREATE FUNCTION pg01_value() RETURNS int LANGUAGE plpgsql AS $fn_1$
    BEGIN
      PERFORM $$; COMMIT; -- $$;
      RETURN 42;
    END;
    $fn_1$;
    DO $$ BEGIN INSERT INTO pg01_probe VALUES (pg01_value()); END; $$;
    SELECT 'literal $x$' AS "label", 1 AS name$part$;
    /* nested /* ; COMMIT; */ ; END; */`;
  for (const tail of ["COMMIT;", "BEGIN;", "END;", "ROLLBACK;", "ABORT;", "START /* x */ TRANSACTION;",
    "PREPARE TRANSACTION 'test';", "DO $tag$ BEGIN NULL; END; $TAG$;"]) {
    await fs.writeFile(file, valid + tail);
    await assert.rejects(migrate(pool, dir), /INVALID_MIGRATION_BODY 0002_function/);
  }
  assert.equal((await db.one("SELECT to_regclass('schema_migrations') AS name")).name, null);
  await fs.writeFile(file, valid);
  await migrate(pool, dir);
  await migrate(pool, dir);
  assert.deepEqual(await db.many("SELECT * FROM pg01_probe"), [{ i: 42 }]);
});

test("PG01-13 同名楼栋与同范围角色已有其他 ID，seed 保留 ID 和原状态", async t => {
  const { db } = await isolated(t);
  await seed(db);
  await db.query("UPDATE buildings SET id='existing_building', status='closed'");
  await db.query("UPDATE user_roles SET id='existing_role', scope_id='', active=false");
  const read = "SELECT row_to_json(b) AS building, row_to_json(r) AS role FROM buildings b CROSS JOIN user_roles r";
  const before = await db.one(read);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await seed(db), { campuses: 0, buildings: 0, users: 0, user_roles: 0 });
  }
  assert.deepEqual(await db.one(read), before);
});

test("验证基线两业务参数、十档报酬与六个关闭开关，seed 可重入且保留已有数据", async t => {
  const { db } = await isolated(t);
  const pricing = await db.many(`SELECT channel, min_subtotal_fen, delivery_fee_fen,
      member_min_subtotal_fen, member_delivery_fee_fen, allow_cross_merchant, noodle_service_fee_fen
    FROM channel_pricing WHERE revision = 1 ORDER BY channel`);
  assert.deepEqual(pricing.map(row => Object.values(row)), [
    ["convenience", 750, 50, 0, 0, null, 100], ["hot_food", 1500, 100, 0, 0, true, null]
  ]);
  const plans = await db.many(`SELECT channel, price_fen, duration_seconds, auto_renew,
      noodle_free_uses_per_period FROM membership_plans ORDER BY channel`);
  assert.deepEqual(plans.map(row => Object.values(row)), [
    ["convenience", 399, 2592000, false, 5], ["hot_food", 399, 2592000, false, null]
  ]);
  const tiers = await db.many(`SELECT channel, array_agg(reward_fen ORDER BY order_count) AS fees
    FROM runner_trip_fee_tiers WHERE pricing_revision = 1 GROUP BY channel ORDER BY channel`);
  assert.deepEqual(tiers, [
    { channel: "convenience", fees: [120, 200, 270, 320, 350] },
    { channel: "hot_food", fees: [150, 260, 330, 400, 450] }
  ]);
  const gates = await db.many("SELECT gate_key FROM feature_gates WHERE NOT enabled ORDER BY gate_key");
  assert.deepEqual(gates.map(row => row.gate_key), [
    "auto_voice_call", "live_membership_billing", "live_merchant_fulfillment",
    "live_payment", "live_settlement", "production_publish"
  ]);
  await assert.rejects(db.query("UPDATE feature_gates SET enabled=true WHERE gate_key='live_payment'"),
    { code: "23514" });
  assert.deepEqual(await seed(db), { campuses: 1, buildings: 1, users: 1, user_roles: 1 });
  await db.query("UPDATE campuses SET status='closed' WHERE id='pg01_campus'");
  assert.deepEqual(await seed(db), { campuses: 0, buildings: 0, users: 0, user_roles: 0 });
  assert.equal((await db.one("SELECT status FROM campuses")).status, "closed");
  assert.deepEqual(await db.many("SELECT * FROM orders"), []);
});
