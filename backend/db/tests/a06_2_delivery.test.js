"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  fixture,
  basket,
  runner,
  buyer,
  admin,
  hot,
  shop,
} = require("./a10_fixture");
const other = "mock-runner-run_demo_002";
const trips = "/deliveries/trips";
async function setup(t) {
  const ctx = await fixture(t);
  const { api, db, pay, codes } = ctx;
  async function order(channel = hot, cross = false) {
    const id = await pay(
      (await api(buyer, "/checkout/quote", basket(channel, cross))).quoteId,
    );
    const stores = await db.many(
      "SELECT * FROM merchant_orders WHERE order_id=$1",
      [id],
    );
    for (const m of stores)
      if (m.kitchen_status === "pending")
        await api(
          "mock-merchant-" + m.merchant_id,
          "/merchant/orders/" + m.id + "/accept",
          {},
        );
    const task = (
      await db.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [id])
    ).id;
    const path = "/deliveries/" + task;
    const ready = (m) =>
      api(
        "mock-merchant-" + m.merchant_id,
        "/merchant/orders/" + m.id + "/ready",
        {},
      );
    const pickup = (m, status) =>
      api(
        runner,
        path + "/pickup",
        { merchantOrderId: m.id, pickupCode: m.pickup_code },
        status,
      );
    return {
      id,
      task,
      path,
      stores,
      ready,
      pickup,
      deliveryCode: codes.get(id),
    };
  }
  async function picked() {
    const o = await order();
    await api(runner, o.path + "/claim", {});
    await o.ready(o.stores[0]);
    await o.pickup(o.stores[0]);
    const { items } = await api(runner, o.path);
    return { ...o, finish: o.path + "/items/" + items[0].itemId + "/complete" };
  }
  return { ...ctx, order, picked };
}
test("A06-2 overlapping claims are atomic, scoped and capped", async (t) => {
  const { api, db, order } = await setup(t);
  const taskIds = [];
  for (let i = 0; i < 6; i++) taskIds.push((await order()).task);
  const conv = await order(shop);
  const list = await api(runner, "/deliveries/available?channel=" + hot);
  assert.equal(list.items.length, 6);
  assert.doesNotMatch(
    JSON.stringify(list),
    /address|phone|roomNo|bedNo|contactName|deliveryCode/i,
  );
  await api(runner, trips, { taskIds: [conv.task, taskIds[0]] }, 409);
  await api(runner, trips, { taskIds }, 409);
  const pair = await Promise.all(
    [runner, other].map((token, i) =>
      api(token, trips, { taskIds: taskIds.slice(0, i ? 2 : 5) }, [200, 409]),
    ),
  );
  assert.equal(pair.filter(Boolean).length, 1);
  const winner = pair[0] ? runner : other,
    loser = pair[0] ? other : runner;
  const trip = pair.find(Boolean);
  assert.equal(
    (
      await db.one(
        "SELECT count(*)::int n FROM delivery_tasks WHERE runner_id IS NOT NULL",
      )
    ).n,
    trip.orderCount,
  );
  const path = "/deliveries/" + taskIds[0];
  await api(loser, path, null, 403);
  assert.ok((await api(winner, path)).address);
  const tripId = trip.tripId;
  if (trip.orderCount === 2)
    await api(winner, trips, { tripId, taskIds: taskIds.slice(2, 5) });
  await api(winner, conv.path + "/claim", { tripId }, 409);
  await api(winner, "/deliveries/" + taskIds[5] + "/claim", { tripId }, 409);
  assert.equal(
    (
      await db.one(
        "SELECT count(*)::int n FROM outbox_events WHERE event_type='delivery.claimed'",
      )
    ).n,
    5,
  );
});
test("A06-2 multi-store pickup, replay and one ledger posting after restart", async (t) => {
  const { api, db, order, restart } = await setup(t);
  const { path, stores, ready, pickup, deliveryCode } = await order(hot, true);
  const claim = () => api(runner, path + "/claim", {}, 200, "POST", "claim");
  assert.deepEqual(await claim(), await claim());
  const { items } = await api(runner, path);
  const finish = path + "/items/" + items[0].itemId + "/complete";
  await pickup(stores[0], 409);
  await ready(stores[0]);
  await pickup(stores[0]);
  await api(runner, finish, { deliveryCode }, 409);
  await ready(stores[1]);
  await pickup(stores[1]);
  await api(other, finish, { deliveryCode }, 403);
  await restart();
  const done = () => api(runner, finish, { deliveryCode }, 200, "POST", "done");
  await Promise.all([done(), done()]);
  await api(
    runner,
    path + "/items/" + items[1].itemId + "/complete",
    { deliveryCode },
    409,
  );
  assert.deepEqual(
    await db.many(
      "SELECT amount_fen::int FROM settlement_entries WHERE entry_type='runner_payable'",
    ),
    [{ amount_fen: 150 }],
  );
  assert.equal(
    (
      await db.one(
        "SELECT count(*)::int n FROM outbox_events WHERE event_type='delivery.item_delivered'",
      )
    ).n,
    2,
  );
  assert.equal((await api(runner, path)).address, undefined);
});
test("A06-2 wrong attempts survive restart, exception is audited", async (t) => {
  const { api, db, picked, restart } = await setup(t);
  const { path, finish, deliveryCode } = await picked();
  for (const key of ["a", "a", "b", "c", "d", "e"])
    await api(runner, finish, { deliveryCode: "000000" }, 400, "POST", key);
  await restart();
  await api(runner, finish, { deliveryCode }, 409);
  await api(runner, path + "/exception", { reason: "无人接收" });
  assert.equal(
    (
      await db.one(
        "SELECT count(*)::int n FROM audit_logs WHERE action='delivery.invalid_code'",
      )
    ).n,
    5,
  );
  assert.equal(
    (await db.one("SELECT status FROM runner_trips")).status,
    "exception",
  );
  assert.equal(
    await db.one(
      "SELECT * FROM settlement_entries WHERE entry_type='runner_payable'",
    ),
    null,
  );
});
test("A06-2 pending and approved full refund block handoff", async (t) => {
  const { api, db, picked } = await setup(t);
  const { id, path, finish, deliveryCode } = await picked();
  await api(runner, path + "/depart", {});
  const { refundId } = await api(buyer, "/orders/" + id + "/refund", {
    reason: "test",
  });
  await api(runner, finish, { deliveryCode }, 409);
  await api(admin, "/admin/refunds/" + refundId + "/approve", {
    reason: "test",
  });
  await api(runner, finish, { deliveryCode }, 409);
  assert.equal(
    (await db.one("SELECT status FROM delivery_tasks")).status,
    "cancelled",
  );
  assert.equal(
    (await db.one("SELECT status FROM runner_trips")).status,
    "exception",
  );
});
test("A06-2 only last handoff posts trip, outbox failure rolls back and key retries", async (t) => {
  const { api, db, order } = await setup(t);
  const orders = [await order(), await order()];
  const { tripId, rewardFen } = await api(runner, trips, {
    taskIds: orders.map((o) => o.task),
  });
  const ledger = () =>
    db.one(
      "SELECT amount_fen::int FROM settlement_entries WHERE settlement_key=$1",
      ["trip:runner_payable:" + tripId],
    );
  for (const [index, o] of orders.entries()) {
    await o.ready(o.stores[0]);
    await o.pickup(o.stores[0]);
    const { items } = await api(runner, o.path);
    const finish = (status) =>
      api(
        runner,
        o.path + "/items/" + items[0].itemId + "/complete",
        { deliveryCode: o.deliveryCode },
        status,
        "POST",
        "finish" + index,
      );
    if (index) {
      await db.query(
        "ALTER TABLE outbox_events ADD CONSTRAINT reject_done CHECK(event_type<>'delivery.completed') NOT VALID",
      );
      await finish(500);
      assert.equal((await api(runner, o.path)).status, "picked_up");
      await db.query("ALTER TABLE outbox_events DROP CONSTRAINT reject_done");
    }
    assert.equal(await ledger(), null);
    await finish(200);
  }
  assert.deepEqual(await ledger(), { amount_fen: rewardFen });
  assert.equal(
    await db.one(
      "SELECT 1 FROM idempotency_keys WHERE response_body->'data' ? 'deliveryCode' LIMIT 1",
    ),
    null,
  );
});
test("A06-2 refund and completion serialize on the parent", async (t) => {
  const { api, db, picked } = await setup(t);
  const { id, finish, deliveryCode } = await picked();
  const [done] = await Promise.all([
    api(runner, finish, { deliveryCode }, [200, 409]),
    api(buyer, "/orders/" + id + "/refund", { reason: "test" }),
  ]);
  const state = await db.one(
    `SELECT payment_status,fulfillment_status,
 (SELECT count(*)::int FROM settlement_entries WHERE entry_type='runner_payable') postings,
 (SELECT count(*)::int FROM outbox_events WHERE event_type='delivery.completed') events
 FROM orders WHERE id=$1`,
    [id],
  );
  assert.equal(state.payment_status, "refund_pending");
  assert.equal(state.fulfillment_status, done ? "delivered" : "ready");
  assert.equal(state.postings, done ? 1 : 0);
  assert.equal(state.events, state.postings);
});
