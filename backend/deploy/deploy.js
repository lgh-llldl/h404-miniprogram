"use strict";
const { execFileSync } = require("node:child_process");
const { createPool } = require("../db/pool");
const { baseline, check } = require("./probes");
function admin(sql) {
  require("./config").testConfig();
  const url = new URL(process.env.DATABASE_URL);
  return execFileSync(
    "psql",
    [
      "-Xw",
      "-h",
      url.hostname,
      "-p",
      url.port,
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      sql,
    ],
    { env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "pipe"] },
  )
    .toString()
    .trim();
}
async function deploy() {
  const { database } = require("./config").testConfig();
  await baseline();
  const owner = admin(
    "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='" +
      database +
      "'",
  );
  if (!owner)
    admin("CREATE DATABASE " + database + " OWNER h404_a11 TEMPLATE template0");
  else if (owner !== "h404_a11") throw Error("OWNER");
  const pool = createPool();
  try {
    const results = await migrateTest(pool);
    console.log(JSON.stringify(results.map((r) => [r.version, r.status])));
  } finally {
    await pool.end();
  }
}
async function migrateTest(pool) {
  await baseline();
  const {
    rows: [state],
  } = await pool.query(
    "SELECT to_regclass('schema_migrations') AS history, EXISTS(SELECT FROM pg_tables WHERE schemaname=current_schema()) AS populated",
  );
  if (state.populated && !state.history) throw Error("UNTRACKED_DATABASE");
  const results = await require("../db/migrate").migrate(pool);
  if (!(await check(pool, "/readyz"))) throw Error("NOT_READY");
  return results;
}
module.exports = { admin, migrateTest };
if (require.main === module)
  deploy().catch((e) => {
    console.error(
      /^CHECKSUM_MISMATCH /.test(e.message)
        ? "CHECKSUM_MISMATCH"
        : "DEPLOY_FAILED",
    );
    process.exitCode = 1;
  });
