"use strict";
const { target, pg, totals, checksums } = require("./backup");
const { admin } = require("./deploy");
const fs = require("node:fs");
function drill(file, schema) {
  const c = target(schema);
  if (fs.readFileSync(file + ".sha256", "utf8") !== checksums(file))
    throw Error("CHECKSUM");
  const source = JSON.parse(fs.readFileSync(file + ".manifest.json", "utf8"));
  const name =
    "h404_drill_" + require("node:crypto").randomUUID().replaceAll("-", "");
  const copy = schema ? { ...c, schema: name } : { ...c, database: name };
  const args = ["--exit-on-error", "--no-owner", "--no-acl", file];
  const sql = (input) =>
    pg(c, "psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-1", "-f", "-"], input);
  if (schema) {
    // pg_restore -n filters only. Rename the generated identifier outside COPY records.
    const script = pg(c, "pg_restore", ["-f", "-", ...args]);
    if (!script.split("\n").includes("CREATE SCHEMA " + schema + ";"))
      throw Error("SCHEMA_MISMATCH");
    let data = false;
    const mapped = script
      .split("\n")
      .map((line) => {
        if (data) {
          if (line === "\\.") data = false;
          return line;
        }
        if (/^COPY .* FROM stdin;$/.test(line)) data = true;
        return line.replaceAll(schema, name);
      })
      .join("\n");
    sql(mapped);
  } else
    admin("CREATE DATABASE " + name + " OWNER h404_a11 TEMPLATE template0");
  try {
    if (!schema) pg(copy, "pg_restore", args);
    const restored = totals(copy);
    return {
      ok: JSON.stringify(source) === JSON.stringify(restored),
      database: copy.database,
      schema: copy.schema,
      source,
      restored,
    };
  } finally {
    if (schema) sql("DROP SCHEMA " + name + " CASCADE;");
    else admin("DROP DATABASE " + name);
  }
}
module.exports = { drill };
if (require.main === module)
  try {
    const report = drill(process.argv[2]);
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } catch {
    console.error('{"ok":false}');
    process.exitCode = 1;
  }
