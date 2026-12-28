"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {memory,label} = require("../../mock/lib/display");
const allocate = require("../display");
const {isolated} = require("./isolated");

test("Daily display boundaries, China midnight, no reuse after 9999", () => {
  const seen = new Set();
  for (const channel of ["hot_food","convenience"]) {
    const counters = new Map();
    const midnight = Date.parse("2026-05-31T16:00:00Z");
    const first = channel === "hot_food" ? "500" : "000";
    assert.equal(memory(counters,channel,midnight-1).displayOrderNo,first);
    assert.deepEqual(memory(counters,channel,midnight),{businessDate:"2026-06-01",displayOrderNo:first});
    for(let n=0;n<5000;n++) seen.add(label(channel,"2026-06-01",n).displayOrderNo);
    assert.equal(label(channel,"2026-06-01",5000).displayOrderNo,null);
  }
  assert.equal(seen.size,10000);
});
test("PG concurrent counters, rollback and independent overflow blocks", async t => {
  const {db} = await isolated(t);
  const next = channel => db.withTransaction(tx=>allocate(tx,channel));
  await assert.rejects(db.withTransaction(async tx=>{
    await allocate(tx,"hot_food");
    throw Error("rollback");
  }),/rollback/);
  const rows = await Promise.all(Array.from({length:16},()=>next("hot_food")));
  assert.deepEqual(rows.map(r=>r.displayOrderNo).sort(),Array.from({length:16},(_,i)=>String(500+i)));
  assert.equal((await next("convenience")).displayOrderNo,"000");
  await db.query("UPDATE daily_order_counters SET ordinal=498");
  for(const [channel,expected] of [["hot_food",["999","1500"]],["convenience",["499","1000"]]]) {
    for(const number of expected) assert.equal((await next(channel)).displayOrderNo,number);
  }
  await db.query("UPDATE daily_order_counters SET ordinal=4998");
  assert.equal((await next("hot_food")).displayOrderNo,"9999");
  assert.equal((await next("hot_food")).displayOrderNo,null);
});
