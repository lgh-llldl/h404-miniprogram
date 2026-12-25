"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const MIGRATIONS = path.join(__dirname, "migrations");
const BASELINE = "0001_init";
const UPSTREAM_WRAPPED = new Set([BASELINE, "0002_combined_membership"]);

// 按出现顺序跳过注释和引号，避免函数体中的引号、分号或注释吞掉后续顶层语句。
// PostgreSQL 允许标识符中含 $，只有独立的 $tag$ 才是定界符。
function topLevelSql(sql, version) {
  const tokens = /--[^\r\n]*|\/\*|e'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$|([a-z_\u0080-\uffff][\w$\u0080-\uffff]*)/gi;
  const invalid = () => new Error("INVALID_MIGRATION_BODY " + version);
  let body = "", start = 0, match;
  while ((match = tokens.exec(sql))) {
    if (match[1]) continue; // 完整保留普通标识符和关键字。
    const token = match[0];
    if (token.startsWith("$")) {
      const end = sql.indexOf(token, tokens.lastIndex);
      if (end === -1) throw invalid();
      tokens.lastIndex = end + token.length;
    } else if (token === "/*") {
      const markers = /\/\*|\*\//g;
      markers.lastIndex = tokens.lastIndex;
      for (let depth = 1; depth > 0;) {
        const marker = markers.exec(sql);
        if (!marker) throw invalid();
        depth += marker[0] === "/*" ? 1 : -1;
      }
      tokens.lastIndex = markers.lastIndex;
    }
    body += sql.slice(start, match.index) + " ";
    start = tokens.lastIndex;
  }
  return body + sql.slice(start);
}

async function filesIn(directory = MIGRATIONS) {
  const names = (await fs.readdir(directory)).filter(name => name.endsWith(".sql")).sort();
  if (names[0] !== BASELINE + ".sql") throw new Error("BASELINE_REQUIRED");

  const files = [];
  for (const name of names) {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name)
      || files.at(-1)?.version.slice(0, 4) === name.slice(0, 4)) {
      throw new Error("INVALID_MIGRATION_NAME");
    }
    const bytes = await fs.readFile(path.join(directory, name));
    const version = name.slice(0, -4);
    let sql = bytes.toString("utf8");
    // 0001 与 main 已发布的 0002_combined_membership 也可由 psql 独立执行。
    // 仅在内存移去最外层事务；校验和始终取原始文件字节，文件本身不改。
    if (UPSTREAM_WRAPPED.has(version)) {
      const wrapped = /^(?:\s*--[^\n]*\n)*\s*BEGIN;([\s\S]+)COMMIT;\s*$/i.exec(sql);
      if (!wrapped) throw new Error(version === BASELINE ? "INVALID_BASELINE_WRAPPER" : "INVALID_MIGRATION_BODY " + version);
      sql = wrapped[1];
    }
    // 仅接受受版本控制的普通事务内 SQL。新脚本由运行器统一控制提交。
    const body = topLevelSql(sql, version);
    if (!body.trim() || /(?:^|;)\s*(?:BEGIN|START\s+TRANSACTION|END|COMMIT|ROLLBACK|ABORT|PREPARE\s+TRANSACTION)\b/i.test(body)) {
      throw new Error("INVALID_MIGRATION_BODY " + version);
    }
    files.push({ version, sql, checksum: createHash("sha256").update(bytes).digest("hex") });
  }
  return files;
}

async function history(client, files) {
  const { rows: [table] } = await client.query(
    "SELECT to_regclass('schema_migrations') IS NOT NULL AS present"
  );
  if (!table.present) return 0;
  const { rows } = await client.query(
    "SELECT version, checksum FROM schema_migrations ORDER BY version"
  );
  if (!rows.length) throw new Error("MIGRATION_HISTORY_MISMATCH");
  // 已应用的记录必须是本地有序列表的完整前缀，不能补插旧版本或忽略缺失文件。
  for (const [index, row] of rows.entries()) {
    const file = files[index];
    if (file?.version !== row.version) throw new Error("MIGRATION_HISTORY_MISMATCH");
    if (file.checksum !== row.checksum) throw new Error("CHECKSUM_MISMATCH " + file.version);
  }
  return rows.length;
}

async function apply(client, { version, sql, checksum }) {
  await client.query("BEGIN");
  try {
    await client.query(sql);
    if (version === BASELINE) {
      // 仅替换本事务内由 0001 刚写入的占位符，绝不回填既有库的未知历史。
      const result = await client.query(
        "UPDATE schema_migrations SET checksum = $2 WHERE version = $1 AND checksum = $3",
        [version, checksum, "h404-v1.4-0001"]
      );
      if (result.rowCount !== 1) throw new Error("BASELINE_MARKER_MISSING");
    } else {
      await client.query(
        "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [version, checksum]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function run(pool, directory, write) {
  const files = await filesIn(directory);
  const client = await pool.connect();
  try {
    // 跨文件保持同一个会话锁，先拿锁再读取历史，空库也没有建表竞态。
    await client.query("SELECT pg_advisory_lock(404, 1)");
    const count = await history(client, files);
    const result = [];
    for (const [index, file] of files.entries()) {
      const applied = index < count;
      if (!applied && write) await apply(client, file);
      result.push({
        version: file.version, checksum: file.checksum,
        status: applied ? "applied" : write ? "migrated" : "pending"
      });
    }
    return result;
  } finally {
    // 专用会话结束即释放 advisory lock，包括 SQL 失败或断线的路径。
    client.release(true);
  }
}

const migrate = (pool, directory = MIGRATIONS) => run(pool, directory, true);
const status = (pool, directory = MIGRATIONS) => run(pool, directory, false);

module.exports = { filesIn, migrate, status };