"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { monitor } = require("../../deploy/monitor");
const { isolated } = require("./isolated");

function fixture(t) {
  const dir = fs.mkdtempSync(__dirname + "/a12-monitor-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = dir + "/api", sink = dir + "/alerts";
  fs.writeFileSync(log, JSON.stringify({ requestId: "fixture", pid: process.pid }));
  t.mock.method(global, "fetch", async () => new Response("ok"));
  return { dir, sink, sample: (pool) => monitor(pool, 18111, log, sink) };
}

test("A12 refuse unsafe alert paths without writing", async t => {
  const { dir, sink, sample } = fixture(t);
  const poll = () => sample({ query: async () => { throw Error("fixture"); } });
  fs.writeFileSync(sink, "untouched");
  fs.chmodSync(sink, 0o644);
  await assert.rejects(poll, /UNSAFE_ALERT/);
  assert.equal(fs.readFileSync(sink, "utf8"), "untouched");
  fs.renameSync(sink, dir+"/target");
  fs.chmodSync(dir+"/target", 0o600);
  fs.symlinkSync(dir+"/target", sink);
  await assert.rejects(poll, /UNSAFE_ALERT/);
  fs.unlinkSync(sink);
  fs.linkSync(dir+"/target", sink);
  await assert.rejects(poll, /UNSAFE_ALERT/);
  fs.unlinkSync(sink);
  fs.mkdirSync(sink);
  await assert.rejects(poll, /UNSAFE_ALERT/);
  fs.rmdirSync(sink);
  fs.symlinkSync(dir+"/target", sink+".state");
  await assert.rejects(poll, /UNSAFE_ALERT/);
  fs.unlinkSync(sink+".state");
  fs.chmodSync(dir, 0o755);
  await assert.rejects(poll, /UNSAFE_ALERT/);
  assert.equal(fs.readFileSync(dir+"/target","utf8"), "untouched");
});

test("A12 PG delayed events, backlog age, dedupe, fault and recovery", async t => {
  const { pool } = await isolated(t);
  const { sink, sample } = fixture(t);
  const insert = (id, kind, age) => pool.query(`
    INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,
      aggregate_id,aggregate_version,payload,dedupe_key,status,created_at)
    VALUES($1,$2,1,'fixture',$1,1,'{"secret":"do-not-log"}',$1,'pending',
      now()-$3::int*interval '1 second')`, [id,kind,age]);
  await insert("private-event-a", "payment.exception", 125);
  await insert("private-event-b", "merchant.timeout", 420);
  const first = await sample(pool);
  assert.ok(first.alerts.includes("payment.exception"));
  assert.ok(first.alerts.includes("backlog"));
  assert.ok(first.backlogAgeSec >= 420);
  const repeat = await sample(pool);
  assert.ok(!repeat.alerts.includes("payment.exception"));
  assert.ok(!repeat.alerts.includes("backlog"));
  // 推进两个采样之间的间隔，无需真实等待十分钟。
  const state = sink + ".state";
  const checkpoint = JSON.parse(fs.readFileSync(state));
  checkpoint.sampled -= 600000;
  fs.writeFileSync(state, JSON.stringify(checkpoint));
  await pool.query("ALTER TABLE notification_jobs RENAME TO paused_jobs");
  assert.ok((await sample(pool)).alerts.includes("business_metrics_unavailable"));
  assert.deepEqual(JSON.parse(fs.readFileSync(state)), checkpoint);
  await pool.query("ALTER TABLE paused_jobs RENAME TO notification_jobs");
  await insert("private-event-d", "refund.exception", 540);
  await insert("private-event-c", "payment.exception", 95);
  await pool.query("INSERT INTO outbox_deliveries(consumer,event_id,state,attempts) VALUES('fixture','private-event-c','dead',5)");
  const recovered = await sample(pool);
  assert.ok(recovered.alerts.includes("payment.exception"));
  assert.ok(recovered.alerts.includes("dead"));
  assert.ok(recovered.alerts.includes("refund.exception"));
  const again = await sample(pool);
  assert.ok(!again.alerts.includes("refund.exception"));
  assert.ok(!again.alerts.includes("dead"));
  assert.equal(fs.statSync(state).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(state,"utf8"), /private-event|do-not-log/);
  await pool.query("DELETE FROM outbox_deliveries WHERE consumer='fixture'");
  await sample(pool);
  await pool.query("INSERT INTO outbox_deliveries(consumer,event_id,state,attempts) VALUES('fixture','private-event-c','dead',5)");
  assert.ok((await sample(pool)).alerts.includes("dead"));
  assert.equal(fs.statSync(sink).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(sink,"utf8"), /private-event|do-not-log/);
});
