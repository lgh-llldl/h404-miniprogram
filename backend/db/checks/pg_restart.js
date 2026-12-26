"use strict";

// Opt-in restart acceptance for an exclusive h404_pgtest database.
// The default npm test never runs this script and never restarts PostgreSQL.
const assert = require("node:assert/strict");
const { exec } = require("node:child_process");
const { promisify } = require("node:util");
const { fixture, basket, buyer, runner, hot } = require("../tests/a10_fixture");
const { prepareTripRecovery } = require("../tests/trip_recovery");
const { createPool } = require("../pool");
const { createDal } = require("../dal");

const run = promisify(exec);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function refuse(message) {
  console.error("PG_RESTART_CHECK_REFUSED: " + message);
  process.exit(2);
}

function testDatabaseName() {
  try {
    const url = new URL(process.env.H404_PG_TEST_DATABASE_URL);
    return decodeURIComponent(url.pathname.slice(1));
  } catch {
    return "";
  }
}

async function waitForDatabase(db) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await db.one("SELECT 1 AS ok");
      return;
    } catch (error) {
      if (attempt === 59) throw error;
      await sleep(500);
    }
  }
}

async function snapshot(db, orderId, taskId, tripId) {
  return {
    task: await db.one(
      "SELECT d.status,o.delivery_code_hash FROM delivery_tasks d JOIN orders o ON o.id=d.order_id WHERE d.id=$1",
      [taskId],
    ),
    invalid: await db.one(
      "SELECT count(*)::int n FROM audit_logs WHERE business_id=$1 AND action='delivery.invalid_code'",
      [orderId],
    ),
    idempotency: await db.many(
      "SELECT idempotency_key,http_status,response_body FROM idempotency_keys WHERE idempotency_key=ANY($1) ORDER BY idempotency_key",
      [["restart-claim", "restart-bad-1", "restart-bad-2"]],
    ),
    outbox: await db.many(
      "SELECT event_type,count(*)::int n FROM outbox_events WHERE payload->>'orderId'=$1 OR payload->>'taskId'=$2 GROUP BY 1 ORDER BY 1",
      [orderId, taskId],
    ),
    ledger: await db.one(
      "SELECT count(*)::int n FROM settlement_entries WHERE settlement_key=$1",
      ["trip:runner_payable:" + tripId],
    ),
  };
}

async function main() {
  if (process.env.H404_PG_RESTART_CHECK !== "1")
    refuse("set H404_PG_RESTART_CHECK=1 to allow a real PostgreSQL restart");
  const restartCommand = process.env.H404_PG_RESTART_CMD;
  if (!restartCommand)
    refuse("set H404_PG_RESTART_CMD to the pg_ctl restart command for the exclusive instance");
  const database = testDatabaseName();
  if (!/^h404_pgtest(?:_[a-z0-9_]+)?$/.test(database))
    refuse("H404_PG_TEST_DATABASE_URL must name an isolated h404_pgtest database");

  const cleanups = [];
  const t = { after: (fn) => cleanups.push(fn) };
  let postPool;
  try {
    const ctx = await fixture(t);
    const { api, db, pay, codes } = ctx;
    const { quoteId } = await api(buyer, "/checkout/quote", basket(hot));
    const orderId = await pay(quoteId);
    const stores = await db.many(
      "SELECT * FROM merchant_orders WHERE order_id=$1 ORDER BY id",
      [orderId],
    );
    assert.ok(stores.length > 0, "expected merchant orders");
    for (const store of stores) {
      const token = "mock-merchant-" + store.merchant_id;
      const path = "/merchant/orders/" + store.id;
      if (store.kitchen_status === "pending") await api(token, path + "/accept", {});
      await api(token, path + "/ready", {});
    }
    const taskId = (
      await db.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [orderId])
    ).id;
    const path = "/deliveries/" + taskId;
    const claim = await api(runner, path + "/claim", {}, 200, "POST", "restart-claim");
    for (const store of stores)
      await api(runner, path + "/pickup", {
        merchantOrderId: store.id,
        pickupCode: store.pickup_code,
      });
    const detail = await api(runner, path);
    const finish = path + "/items/" + detail.items[0].itemId + "/complete";
    await api(runner, finish, { deliveryCode: "000000" }, 400, "POST", "restart-bad-1");
    await api(runner, finish, { deliveryCode: "000000" }, 400, "POST", "restart-bad-2");

    const before = await snapshot(db, orderId, taskId, claim.tripId);
    assert.ok(["picked_up", "delivering"].includes(before.task.status));
    assert.equal(before.invalid.n, 2);
    assert.equal(before.ledger.n, 0);

    const recover = await prepareTripRecovery(t);
    const started = "SELECT pg_postmaster_start_time()::text AS started";
    const original = await db.one(started);
    const restart = await run(restartCommand, { timeout: 120000 });
    if (restart.stdout.trim()) console.error(restart.stdout.trim());
    if (restart.stderr.trim()) console.error(restart.stderr.trim());

    postPool = createPool({ test: true, schema: ctx.schema });
    const postDb = createDal(postPool);
    await waitForDatabase(postDb);
    assert.notEqual((await postDb.one(started)).started, original.started);
    const recovery = await recover();
    await ctx.restart();

    assert.deepEqual(await snapshot(postDb, orderId, taskId, claim.tripId), before);
    await api(runner, finish, { deliveryCode: "000000" }, 400, "POST", "restart-bad-1");
    assert.deepEqual(await snapshot(postDb, orderId, taskId, claim.tripId), before);

    const done = await api(runner, finish, { deliveryCode: codes.get(orderId) });
    assert.equal(done.status, "delivered");

    const trip = await postDb.one(
      "SELECT status,order_count,reward_fen FROM runner_trips WHERE id=$1",
      [claim.tripId],
    );
    assert.equal(trip.status, "completed");
    assert.equal(trip.order_count, claim.orderCount);
    assert.equal(trip.reward_fen, claim.rewardFen);
    assert.deepEqual(
      await postDb.one(
        "SELECT amount_fen::int FROM settlement_entries WHERE settlement_key=$1",
        ["trip:runner_payable:" + claim.tripId],
      ),
      { amount_fen: claim.rewardFen },
    );
    const events = await postDb.many(
      "SELECT event_type,count(*)::int n FROM outbox_events WHERE payload->>'orderId'=$1 GROUP BY 1",
      [orderId],
    );
    assert.equal(events.find((row) => row.event_type === "delivery.completed").n, 1);
    assert.equal(
      events.find((row) => row.event_type === "delivery.item_delivered").n,
      detail.items.length,
    );
    assert.equal(
      await postDb.one(
        "SELECT 1 FROM idempotency_keys WHERE response_body::text LIKE $1 LIMIT 1",
        ["%" + codes.get(orderId) + "%"],
      ),
      null,
    );
    console.log(
      JSON.stringify({
        ok: true,
        database,
        taskId,
        tripId: claim.tripId,
        recovery,
        invalidBefore: before.invalid.n,
        payableFen: claim.rewardFen,
      }),
    );
  } finally {
    if (postPool) await postPool.end().catch(() => {});
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        console.error("PG_RESTART_CLEANUP_FAILED: " + error.message);
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
