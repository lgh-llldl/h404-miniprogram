"use strict";
const assert = require("node:assert/strict");
const { fixture } = require("../tests/a10_fixture");
module.exports = async function run(fn) {
  const clean = [];
  try {
    assert.equal(
      process.env.DATABASE_URL,
      process.env.H404_PG_TEST_DATABASE_URL,
    );
    const url = new URL(process.env.DATABASE_URL);
    assert.equal(url.host, "127.0.0.1:5440");
    assert.equal(url.pathname, "/h404_pgtest_a10");
    const ctx = await fixture({ after: (f) => clean.unshift(f) });
    assert.equal(
      (await ctx.db.one("show server_version_num")).server_version_num.slice(
        0,
        2,
      ),
      "17",
    );
    await fn(ctx, url);
  } finally {
    for (const close of clean) await close();
  }
};
