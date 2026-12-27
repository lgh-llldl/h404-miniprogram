"use strict";

const { createPool } = require("./pool");
const { createDal } = require("./dal");
const { migrate, status } = require("./migrate");
const { seed } = require("./seed");

async function main(command) {
  const pool = createPool();
  try {
    if (command === "seed") {
      if ((await status(pool)).some(row => row.status === "pending")) {
        throw new Error("MIGRATIONS_PENDING");
      }
      console.log("seed inserted", await seed(createDal(pool)));
      return;
    }
    if (command !== "migrate" && command !== "status") throw new Error("UNKNOWN_COMMAND");
    const rows = command === "migrate" ? await migrate(pool) : await status(pool);
    for (const { version, status, checksum } of rows) console.log(version, status, checksum);
  } finally {
    await pool.end();
  }
}

// 不打印 SQL、参数、连接串或驱动堆栈。
main(process.argv[2]).catch(error => {
  const safe = /^[A-Z_]+(?: \d{4}_[a-z0-9_]+)?$/.test(error.message);
  const code = /^[A-Z0-9]{5,24}$/.test(error.code) ? error.code : "DB_ERROR";
  console.error("PG01", safe ? error.message : code);
  process.exitCode = 1;
});
