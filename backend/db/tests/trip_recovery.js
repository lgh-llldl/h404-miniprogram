"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture, basket, buyer, merchant, admin, hot, TINY_PNG_B64 } = require("./a10_fixture");

const trips = "/deliveries/trips";
const owner = "run_demo_001";
const privateFields = /address|phone|room|bedLabel|building|contactName|customerId|pickupCode|deliveryCode/i;

// A new client knows only the current server URL and its fixture identity.
async function runnerClient(url, actorId) {
  const login = await fetch(url + "/auth/workbench", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role: "runner", actorId }),
  });
  assert.equal(login.status, 200);
  const { data } = await login.json();
  assert.equal(data.runnerId, actorId);
  assert.ok(data.token);
  return async (path, body, status = 200, key = randomUUID()) => {
    const headers = { authorization: "Bearer " + data.token };
    if (body) {
      headers["content-type"] = "application/json";
      headers["idempotency-key"] = key;
    }
    const res = await fetch(url + path, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
    });
    assert.equal(res.status, status, path);
    const result = await res.json();
    assert.ok(result.requestId);
    if (status === 200) {
      assert.equal(result.code, "OK");
      assert.equal(result.message, "成功");
    } else {
      assert.equal(result.data, null);
      if (status === 403) assert.equal(result.code, "FORBIDDEN");
    }
    if (path.startsWith(trips) || status === 403)
      assert.doesNotMatch(JSON.stringify(result), privateFields);
    return result.data;
  };
}

async function deliveryState(db) {
  return db.one(`SELECT
    (SELECT version FROM runner_trips) AS trip,
    (SELECT version FROM delivery_tasks) AS task,
    (SELECT array_agg(version ORDER BY id) FROM delivery_items) AS items,
    (SELECT count(*) FROM idempotency_keys) AS keys,
    (SELECT count(*) FROM audit_logs) AS audits,
    (SELECT count(*) FROM outbox_events) AS events,
    (SELECT count(*) FROM settlement_entries) AS postings`);
}

async function firstPickup(ctx) {
  const { api, pay, db } = ctx;
  const { quoteId } = await api(buyer, "/checkout/quote", basket(hot, true));
  const orderId = await pay(quoteId);
  const stores = await db.many(
    `SELECT mo.id AS "merchantOrderId",mo.merchant_id AS "merchantId",
            m.name AS "merchantName",mo.kitchen_status,mo.pickup_code
       FROM merchant_orders mo JOIN merchants m ON m.id=mo.merchant_id
      WHERE mo.order_id=$1 ORDER BY mo.merchant_id`,
    [orderId],
  );
  assert.deepEqual(stores.map(s => s.merchantId), ["mer_hot_a", "mer_hot_b"]);
  for (const store of stores) {
    const token = "mock-merchant-" + store.merchantId;
    const path = "/merchant/orders/" + store.merchantOrderId;
    if (store.kitchen_status === "pending") await api(token, path + "/accept", {});
    await api(token, path + "/ready", {});
  }
  const client = await runnerClient(ctx.url(), owner);
  const { items: [available] } = await client("/deliveries/available");
  assert.equal(available.orderId, orderId);
  const path = "/deliveries/" + available.taskId;
  const { tripId } = await client(path + "/claim", {});
  const { items } = await client(path);
  const [first, second] = stores.map(({ merchantOrderId, merchantId, merchantName }) => ({
    itemId: items.find(i => i.merchantOrderId === merchantOrderId).itemId,
    merchantOrderId, merchantId, merchantName, pickupStatus: "pending",
  }));
  const { items: [open] } = await client(trips);
  assert.equal(open.status, "open");
  assert.equal(open.tasks[0].pendingStores.length, 2);
  const { order_no: orderNo } = await db.one("SELECT order_no FROM orders WHERE id=$1", [orderId]);
  const partial = await client(path + "/pickup", {
    merchantOrderId: first.merchantOrderId, orderNo,
  });
  assert.equal(partial.status, "assigned");
  // Only the test oracle retains expected IDs. No client or token survives this phase.
  return {
    tripId, channel: hot, status: "locked", orderCount: 1, rewardFen: 150,
    tasks: [{
      businessDate: available.businessDate, displayOrderNo: available.displayOrderNo,
      taskId: available.taskId, orderId, orderNo, status: "assigned",
      pickedStores: [{ ...first, pickupStatus: "picked_up" }], pendingStores: [second],
    }],
  };
}

// The opt-in PG check can restart its exclusive instance between these two phases.
async function prepareTripRecovery(t) {
  const ctx = await fixture(t);
  const expected = await firstPickup(ctx);
  const oldPid = ctx.pid();
  return async function recover() {
    await ctx.restart();
    assert.notEqual(ctx.pid(), oldPid);
    const client = await runnerClient(ctx.url(), owner);
    const other = await runnerClient(ctx.url(), "run_demo_002");
    const { api, db, codes } = ctx;
    const before = await deliveryState(db);
    const result = await client(trips);
    assert.deepEqual(result, { items: [expected] });
    assert.deepEqual(await client(trips), result);
    const [trip] = result.items;
    const [task] = trip.tasks;
    const [pending] = task.pendingStores;
    const path = "/deliveries/" + task.taskId;
    assert.deepEqual(await other(trips), { items: [] });
    assert.deepEqual(await other(trips + "?runnerId=" + owner), { items: [] });
    await other(path, undefined, 403);
    await other("/orders/" + task.orderId, undefined, 403);
    await api(null, trips, null, 401);
    for (const token of [buyer, merchant, admin]) await api(token, trips, null, 403);
    assert.deepEqual(await deliveryState(db), before);

    const payable = () => db.many(
      `SELECT counterparty_id,settlement_key,amount_fen::int,live_payout
         FROM settlement_entries WHERE entry_type='runner_payable'`,
    );
    assert.deepEqual(await payable(), []);
    const shop = await api("mock-merchant-" + pending.merchantId, "/merchant/orders");
    const { orderNo } = shop.items.find(m => m.merchantOrderId === pending.merchantOrderId);
    const pickup = await client(path + "/pickup", {
      merchantOrderId: pending.merchantOrderId, orderNo,
    });
    assert.equal(pickup.status, "picked_up");
    const uploaded = await client("/uploads/delivery-proof", {
      taskId: task.taskId,
      contentType: "image/png",
      dataBase64: TINY_PNG_B64,
    });
    const finish = path + "/items/" + pending.itemId + "/complete";
    const body = { proofPhotoUrl: uploaded.proofPhotoUrl };
    const done = await client(finish, body, 200, "recovery-finish");
    assert.equal(done.status, "delivered");
    const onePosting = [{
      counterparty_id: owner, settlement_key: "trip:runner_payable:" + trip.tripId,
      amount_fen: 150, live_payout: false,
    }];
    assert.deepEqual(await payable(), onePosting);
    assert.deepEqual(await client(finish, body, 200, "recovery-finish"), done);
    await client(finish, body, 409);
    const postings = await payable();
    assert.deepEqual(postings, onePosting);
    assert.deepEqual(await client(trips), { items: [] });
    assert.equal((await db.one("SELECT status FROM runner_trips")).status, "completed");
    return {
      oldPid, newPid: ctx.pid(), picked: task.pickedStores.length, pending: task.pendingStores.length,
      payableCount: postings.length, payableFen: postings[0].amount_fen,
    };
  };
}

module.exports = { prepareTripRecovery };
