"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { isolated, runChild } = require("./isolated");
const { campuses } = require("../campuses");
const { createPool } = require("../pool");
const sample = require("../../../docs/contracts/samples/payment.succeeded.json");

function campus(id) {
  return { id, name: "PG01 测试校区", status: "open" };
}

test("测试库配置独立，缺省、错误 URL、非隔离目标均拒绝", () => {
  const env = { DATABASE_URL: "postgresql://invalid:bad@localhost/h404_test" };
  assert.throws(() => createPool({ env, test: true }), /TEST_DATABASE_URL_REQUIRED/);
  assert.throws(() => createPool({ env: {} }), /DATABASE_CONFIG_REQUIRED/);
  assert.throws(() => createPool({ env: { DATABASE_URL: "invalid" } }), /INVALID_DATABASE_URL/);
  for (const url of [env.DATABASE_URL, "postgres://invalid:bad@example.org/h404_pgtest",
    "postgres://invalid:bad@localhost/h404_pgtest?dbname=postgres"]) {
    assert.throws(() => createPool({ env: { H404_PG_TEST_DATABASE_URL: url }, test: true }),
      /UNSAFE_DATABASE_TARGET|INVALID_DATABASE_URL/);
  }
});

test("DAL 参数绑定、单行和多行、乐观锁及约束", async t => {
  const { db } = await isolated(t);
  const repo = campuses(db);
  const record = { ...campus(randomUUID()), name: "A'); SELECT 1; --" };
  assert.equal(await repo.findById(record.id), null);
  const saved = await repo.create(record);
  assert.equal(saved.version, 1);
  assert.ok(saved.created_at instanceof Date);
  assert.deepEqual(await repo.findById(record.id), saved);
  assert.equal((await repo.setStatus(record.id, 1, "closed")).version, 2);
  assert.equal(await repo.setStatus(record.id, 1, "open"), null);
  assert.equal((await repo.findById(record.id)).status, "closed");
  await assert.rejects(repo.create(record), { code: "23505" });
  await assert.rejects(repo.create({ ...campus("bad"), status: "other" }), { code: "23514" });
  await assert.rejects(db.one("SELECT generate_series(1, 2)"), /EXPECTED_AT_MOST_ONE_ROW/);
  assert.deepEqual(await db.many("SELECT name FROM campuses"), [{ name: record.name }]);
});

test("业务写入与 outbox 在抛错时一起回滚，事务外连接看不到未提交记录", async t => {
  const { db, pool } = await isolated(t);
  await assert.rejects(db.withTransaction(async tx => {
    await campuses(tx).create(campus("outer"));
    const e = sample;
    await tx.query(`INSERT INTO outbox_events (event_id, event_type, schema_version, aggregate_type,
      aggregate_id, aggregate_version, request_id, payload, dedupe_key, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')`,
    [e.eventId, e.eventType, e.schemaVersion, e.aggregateType, e.aggregateId,
      e.aggregateVersion, e.requestId, e.data, e.dedupeKey]);
    assert.equal((await pool.query("SELECT * FROM campuses")).rowCount, 0);
    assert.equal((await tx.many("SELECT * FROM outbox_events")).length, 1);
    throw new Error("INTENTIONAL_ROLLBACK");
  }), /INTENTIONAL_ROLLBACK/);
  assert.deepEqual(await db.many("SELECT * FROM campuses"), []);
  assert.deepEqual(await db.many("SELECT * FROM outbox_events"), []);
});

test("嵌套保存点回滚唯一冲突，外层继续写入并提交，连接不逃逸", async t => {
  const { db } = await isolated(t);
  let expired;
  const result = await db.withTransaction(async tx => {
    expired = tx;
    await campuses(tx).create(campus("before"));
    const parent = await tx.one("SELECT pg_backend_pid() AS pid");
    await assert.rejects(db.withTransaction(async inner => {
      assert.deepEqual(await inner.one("SELECT pg_backend_pid() AS pid"), parent);
      await campuses(db).create(campus("discard"));
      await campuses(inner).create(campus("before"));
    }), { code: "23505" });
    assert.equal(await campuses(tx).findById("discard"), null);
    return tx.withTransaction(inner => campuses(inner).create(campus("after")));
  });
  assert.equal(result.id, "after");
  assert.deepEqual(await db.many("SELECT id FROM campuses ORDER BY id"), [{ id: "after" }, { id: "before" }]);
  await assert.rejects(expired.query("SELECT 1"), /TRANSACTION_SCOPE_INACTIVE/);
});

test("已释放的内层保存点随外层回滚，吞掉 SQL 错误也不会误报提交", async t => {
  const { db } = await isolated(t);
  await assert.rejects(db.withTransaction(async tx => {
    await tx.withTransaction(child => campuses(child).create(campus("inner")));
    throw new Error("ROLLBACK_OUTER");
  }), /ROLLBACK_OUTER/);
  await assert.rejects(db.withTransaction(async tx => {
    await campuses(tx).create(campus("aborted"));
    await assert.rejects(tx.query("SELECT 1/0"), { code: "22012" });
  }), /TRANSACTION_ABORTED/);
  assert.deepEqual(await db.many("SELECT * FROM campuses"), []);
});

test("独立 Node 进程提交并退出，第二个进程从 PostgreSQL 读回同一记录", async t => {
  const { schema } = await isolated(t);
  const id = randomUUID();
  const written = await runChild("write", schema, id);
  assert.equal(written.id, id);
  assert.deepEqual(await runChild("read", schema, id), written);
});

test("PG01-09 保存点失效时保留根因，外层捕获后仍整笔回滚并丢弃连接", async t => {
  const { db } = await isolated(t);
  const root = new Error("INNER_CAUSE");
  let pid, innerError, afterError;
  await assert.rejects(db.withTransaction(async tx => {
    pid = (await tx.one("SELECT pg_backend_pid() AS pid")).pid;
    await campuses(tx).create(campus("outer"));
    await tx.withTransaction(async inner => {
      await campuses(inner).create(campus("inner"));
      // 主动使保存点失效，随后 ROLLBACK TO 将得到 3B001。
      await inner.query("RELEASE SAVEPOINT h404_sp_1");
      throw root;
    }).catch(error => { innerError = error; });
    await tx.query("SELECT 1").catch(error => { afterError = error; });
  }), error => error === root);
  assert.equal(innerError, root);
  assert.equal(afterError, root);
  assert.notEqual((await db.one("SELECT pg_backend_pid() AS pid")).pid, pid);
  assert.deepEqual(await db.many("SELECT * FROM campuses"), []);
});
