"use strict";

const { createPool } = require("../pool");
const { createDal } = require("../dal");
const { campuses } = require("../campuses");
const { migrate } = require("../migrate");

async function main(action, schema, id) {
  const pool = createPool({ test: true, schema });
  try {
    const db = createDal(pool);
    if (action === "migrate") return (await migrate(pool)).map(row => row.status);
    if (action === "write") {
      return await db.withTransaction(tx => campuses(tx).create({ id, name: "重启验证", status: "closed" }));
    }
    if (action === "read") return await campuses(db).findById(id);
    throw new Error("UNKNOWN_ACTION");
  } finally {
    await pool.end();
  }
}

main(...process.argv.slice(2)).then(value => console.log(JSON.stringify(value))).catch(() => {
  console.error("PG01_CHILD_FAILED");
  process.exitCode = 1;
});
