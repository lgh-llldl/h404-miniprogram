"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createPool } = require("../pool");
const { createDal } = require("../dal");

// 集成测试与 SQL 检查共用。只清理本次创建的随机 schema，无 public 回退。
async function createTestSchema() {
  const schema = "h404_pgtest_" + randomUUID().replaceAll("-", "");
  const pool = createPool({ test: true, schema });
  let created = false;
  async function close() {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool.end();
    }
  }

  try {
    const db = createDal(pool);
    const target = await db.one("SELECT current_database() AS name, current_setting('TimeZone') AS tz");
    assert.match(target.name, /^h404_pgtest(?:_[a-z0-9_]+)?$/);
    assert.equal(target.tz, "UTC");
    await db.query("CREATE SCHEMA " + schema);
    created = true;
    assert.equal((await db.one("SELECT current_schema() AS name")).name, schema);
    return { db, pool, schema, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { createTestSchema };
