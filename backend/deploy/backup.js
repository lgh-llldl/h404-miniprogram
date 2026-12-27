"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
function target(schema) {
  if (!schema) require("./config").testConfig();
  else if (!/^h404_pgtest_[a-f0-9]{32}$/.test(schema)) throw Error("TARGET");
  const pool = require("../db/pool").createPool({ test: !!schema, schema });
  const { host, port, user, password, database } = pool.options;
  pool.end();
  return {
    host,
    port: String(port),
    user,
    password,
    database,
    schema: schema || "public",
  };
}
function pg(c, tool, args, input) {
  return execFileSync(
    tool,
    [
      "-w",
      "-h",
      c.host,
      "-p",
      c.port,
      "-U",
      c.user,
      ...(tool === "pg_restore" && args.includes("-f")
        ? []
        : ["-d", c.database]),
      ...args,
    ],
    {
      env: { PATH: process.env.PATH, PGPASSWORD: c.password },
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  ).toString();
}
function digest(file) {
  const hash = crypto.createHash("sha256"),
    buf = Buffer.alloc(65536),
    fd = fs.openSync(file, "r");
  try {
    let n;
    while ((n = fs.readSync(fd, buf)) > 0) hash.update(buf.subarray(0, n));
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}
function totals(c, snapshot) {
  const query = (sql) =>
    pg(c, "psql", [
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      snapshot
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '" +
          snapshot +
          "'; " +
          sql +
          "; COMMIT"
        : sql,
    ]).trim();
  const sql =
    query(`SELECT string_agg(q,' UNION ALL ' ORDER BY table_name) FROM (
 SELECT t.table_name,format('SELECT %L AS name, count(*) AS rows, jsonb_build_object(%s) AS sums FROM %I.%I',
 t.table_name,string_agg(format('%L,sum(%I::numeric)',c.column_name,c.column_name),',' ORDER BY c.column_name)
 FILTER(WHERE right(c.column_name,4)='_fen'),t.table_schema,t.table_name) q
 FROM information_schema.tables t JOIN information_schema.columns c USING(table_schema,table_name)
 WHERE t.table_schema='${c.schema}' AND t.table_type='BASE TABLE' GROUP BY t.table_schema,t.table_name) s`);
  if (!sql) throw Error("EMPTY");
  // 数值保留为文本，避免 JS 大整数舍入。
  return query(
    "SELECT row_to_json(x) FROM (" + sql + ") x ORDER BY name",
  ).split("\n");
}
function checksums(file, data = file) {
  return ["", ".manifest.json"]
    .map((ext) => digest(data + ext) + "  " + path.basename(file) + ext + "\n")
    .join("");
}
function privateDirectory(directory) {
  const dir = fs.realpathSync(directory),
    stat = fs.statSync(dir),
    root = fs.realpathSync(path.resolve(__dirname, "../.."));
  if (
    dir === root ||
    dir.startsWith(root + "/") ||
    !stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)
  )
    throw Error("UNSAFE_BACKUP");
  return dir;
}
function verifySource(file, c) {
  const dir = privateDirectory(path.dirname(file));
  const name = path.basename(file);
  const prefix = c.database + "_" + c.schema + "_";
  if (!name.startsWith(prefix) || !/^\d{17}_[a-f0-9-]{36}\.dump$/.test(name.slice(prefix.length)))
    throw Error("BACKUP_SOURCE");
  for (const ext of ["", ".manifest.json", ".sha256"]) {
    const stat = fs.lstatSync(path.join(dir, name + ext));
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077))
      throw Error("UNSAFE_BACKUP");
  }
  if (fs.readFileSync(file + ".sha256", "utf8") !== checksums(file))
    throw Error("CHECKSUM");
}
async function backup(directory, keep = 7, schema) {
  const c = target(schema), dir = privateDirectory(directory);
  if (!Number.isSafeInteger(keep) || keep < 1) throw Error("UNSAFE_BACKUP");
  const prefix = c.database + "_" + c.schema + "_";
  const file = path.join(
    dir,
    prefix +
      new Date().toISOString().replace(/\D/g, "") +
      "_" +
      crypto.randomUUID() +
      ".dump",
  );
  const prior = fs
    .readdirSync(dir)
    .filter(
      (n) =>
        n.startsWith(prefix) &&
        /^\d{17}_[a-f0-9-]{36}\.dump$/.test(n.slice(prefix.length)),
    )
    .sort()
    .reverse();
  const tmp = fs.mkdtempSync(path.join(dir, ".dump-"));
  const pool = require("../db/pool").createPool({ test: !!schema, schema });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const snapshot = (await client.query("SELECT pg_export_snapshot() AS id"))
        .rows[0].id;
      const source = totals(c, snapshot);
      pg(c, "pg_dump", [
        "-Fc",
        "--snapshot",
        snapshot,
        ...(schema ? ["-n", schema] : []),
        "-f",
        tmp + "/data",
      ]);
      fs.writeFileSync(
        tmp + "/data.manifest.json",
        JSON.stringify(source) + "\n",
        { mode: 0o600 },
      );
    } finally {
      client.release(true);
    }
    fs.chmodSync(tmp + "/data", 0o600);
    fs.writeFileSync(file + ".sha256", checksums(file, tmp + "/data"), {
      flag: "wx",
      mode: 0o600,
    });
    fs.renameSync(tmp + "/data.manifest.json", file + ".manifest.json");
    fs.renameSync(tmp + "/data", file);
  } finally {
    await pool.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  for (const name of prior.slice(keep - 1)) {
    const old = path.join(dir, name);
    if (fs.existsSync(old + ".sha256")) {
      fs.unlinkSync(old);
      fs.rmSync(old + ".manifest.json", { force: true });
      fs.unlinkSync(old + ".sha256");
    }
  }
  return file;
}
module.exports = { backup, target, pg, totals, checksums, verifySource };
if (require.main === module)
  backup(process.argv[2], Number(process.argv[3] ?? 7))
    .then(console.log)
    .catch(() => {
      console.error("BACKUP_FAILED");
      process.exitCode = 1;
    });
