"use strict";
// Run alone. Restarts ONLY the A10 cluster. Never replace an existing restore DB.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { createPool } = require("../pool");
const {
  buyer,
  admin,
  hot,
  shop,
  basket,
  reason,
} = require("../tests/a10_fixture");
const data = "/workspace/h404-a10-pgdata";
const restore = "h404_pgtest_a10_restore";
const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
async function snapshot(pool) {
  const tables =
    await pool.query(`SELECT table_schema,table_name,array_agg(column_name::text ORDER BY ordinal_position)
FILTER(WHERE right(column_name,4)='_fen' AND data_type IN ('integer','bigint','numeric')) amounts
FROM information_schema.columns JOIN information_schema.tables USING(table_schema,table_name)
WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_type='BASE TABLE' GROUP BY 1,2 ORDER BY 1,2`);
  const result = {};
  for (const { table_schema, table_name, amounts } of tables.rows) {
    const name = quote(table_schema) + "." + quote(table_name);
    const sums = (amounts || [])
      .map((c) => `,sum(${quote(c)}) AS ${quote(c)}`)
      .join("");
    result[name] = (
      await pool.query(
        `SELECT count(*) n,md5(string_agg(row_to_json(t)::text,E'\\n' ORDER BY row_to_json(t)::text COLLATE "C")) digest ${sums} FROM ${name} t`,
      )
    ).rows[0];
  }
  return result;
}
require("./a10_runtime")(
  async ({ pool, db, api, complete, settle, restart, pay }, url) => {
    const identity = async () =>
      db.one(
        "SELECT current_setting('data_directory') dir,pg_postmaster_start_time() started,inet_server_port() port",
      );
    const before = await identity();
    assert.equal(before.dir, data);
    assert.equal(before.port, 5440);
    assert.equal(
      fs.readFileSync(data + "/postmaster.pid", "utf8").split("\n")[3],
      "5440",
    );
    await complete(hot);
    await complete(shop);
    await settle();
    const id = await pay(
      (await api(buyer, "/checkout/quote", basket())).quoteId,
    );
    assert.equal(
      (await api(buyer, "/orders/" + id + "/refund", { reason })).status,
      "succeeded",
    );
    await pay((await api(buyer, "/checkout/quote", basket())).quoteId);
    assert.ok(
      (await api(admin, "/events/outbox/claim", { pageSize: 5 })).items.length,
    );
    const base = await snapshot(pool);
    const check = async (label, target = pool) => {
      const now = await snapshot(target);
      for (const name in base)
        if (JSON.stringify(now[name]) !== JSON.stringify(base[name]))
          console.error("mismatch", name);
      assert.deepEqual(now, base);
      console.log(label, Object.keys(now).length, "tables equal");
    };
    await assert.rejects(
      db.withTransaction(async (tx) => {
        assert.equal(
          (
            await tx.query(
              "UPDATE skus SET stock_qty=stock_qty-1 WHERE id='sku_hot_a_800'",
            )
          ).rowCount,
          1,
        );
        await tx.query("SELECT 1/0");
      }),
      { code: "22012" },
    );
    await check("rollback");
    const dir = fs.mkdtempSync("/tmp/h404-a10-");
    const file = dir + "/db.dump";
    const env = {
      PGHOST: url.hostname,
      PGPORT: url.port,
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
    };
    const pg = (name, ...args) =>
      execFileSync("/usr/lib/postgresql/17/bin/" + name, args, { env });
    let created = false;
    try {
      pg("pg_dump", "-Fc", "-f", file, "h404_pgtest_a10");
      await db.query("CREATE DATABASE " + restore + " TEMPLATE template0");
      created = true;
      pg("pg_restore", "--exit-on-error", "-d", restore, file);
      url.pathname = "/" + restore;
      const copy = createPool({ env: { DATABASE_URL: url.href } });
      try {
        await check("restore", copy);
      } finally {
        await copy.end();
      }
      console.log(JSON.stringify(base));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      if (created) await db.query("DROP DATABASE " + restore);
    }
    await restart();
    await check("Node restart");
    const ctl = (action) =>
      execFileSync(
        "/usr/lib/postgresql/17/bin/pg_ctl",
        [
          "-D",
          data,
          "-l",
          data + "/a10-restart.log",
          "-w",
          ...(action === "stop"
            ? []
            : ["-o", "-p 5440 -k /tmp -c listen_addresses=127.0.0.1"]),
          action,
        ],
        { stdio: "inherit" },
      );
    // Explicit outage exercises HTTP error handling separately from restart.
    ctl("stop");
    try {
      await api(buyer, "/products?channel=" + hot, null, 500);
      console.log("offline products HTTP 500");
    } finally {
      ctl("start");
    }
    await api(buyer, "/products?channel=" + hot);
    await check("reconnect");
    ctl("restart");
    await new Promise((resolve) => setTimeout(resolve, 250)); // drain idle pool disconnect events after synchronous pg_ctl
    assert.ok((await identity()).started > before.started);
    await api(buyer, "/products?channel=" + hot);
    await check("PG restart");
  },
).catch((e) => {
  console.error(
    e.code || e.name,
    e.stack.split("\n").filter((l) => l.startsWith("    at")),
  );
  process.exitCode = 1;
});
