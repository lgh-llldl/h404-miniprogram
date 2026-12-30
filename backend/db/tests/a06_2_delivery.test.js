"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  fixture,
  basket,
  runner,
  buyer,
  admin,
  hot,
  shop,
  TINY_PNG_B64,
} = require("./a10_fixture");
const { prepareTripRecovery } = require("./trip_recovery");
const { route } = require("../pg_auth");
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
    const { order_no: orderNo } = await db.one("SELECT order_no FROM orders WHERE id=$1", [id]);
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
        { merchantOrderId: m.id, orderNo },
        status,
      );
    const uploadProof = async (tok = runner) => {
      const up = await api(tok, "/uploads/delivery-proof", {
        taskId: task,
        contentType: "image/png",
        dataBase64: TINY_PNG_B64,
      });
      return up.proofPhotoUrl;
    };
    return {
      id,
      orderNo,
      task,
      path,
      stores,
      ready,
      pickup,
      uploadProof,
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
test("A06-2 recover a partially picked trip after API restart and fresh runner login", async (t) => {
  const recover = await prepareTripRecovery(t);
  await recover();
});
test("A06-2 list keeps tasks grouped by trip and scoped to each runner", async (t) => {
  const { api, order } = await setup(t);
  const first = await order(), second = await order(), extra = await order(), shopOrder = await order(shop), theirs = await order();
  const batch = await api(runner, trips, { taskIds: [first.task, second.task] });
  // Owner-confirmed single_active_trip: same-channel claim merges into the one unfinished trip.
  const merged = await api(runner, extra.path + "/claim", {});
  assert.equal(merged.tripId, batch.tripId);
  assert.equal(merged.orderCount, 3);
  // Cross-channel claim must be rejected while that unfinished trip is still open/locked.
  await api(runner, shopOrder.path + "/claim", {}, 409);
  const separate = await api(other, theirs.path + "/claim", {});
  await deliver(api, first);
  const { items } = await api(runner, trips);
  assert.equal(items.length, 1);
  const locked = items.find(trip => trip.tripId === batch.tripId);
  assert.equal(locked.status, "locked");
  assert.deepEqual(locked.tasks.map(task => task.status).sort(), ["assigned", "assigned", "delivered"]);
  assert.deepEqual(
    locked.tasks.map(task => task.taskId).sort(),
    [first.task, second.task, extra.task].sort(),
  );
  assert.deepEqual((await api(other, trips)).items.map(trip => trip.tripId), [separate.tripId]);

  // A refund on the delivered order flags the unfinished trip without undoing the handoff.
  await refund(api, first);
  const review = (await api(runner, trips)).items.find(trip => trip.tripId === batch.tripId);
  assert.deepEqual(review, { ...locked, status: "exception" });
});
test("A06-2 two merchants share one task, one photo, one completion and one customer message", async t => {
  const { api, db, order } = await setup(t);
  const o = await order(hot, true);
  assert.equal(o.stores.length, 2);
  assert.deepEqual(await db.many("SELECT id FROM delivery_tasks WHERE order_id=$1", [o.id]), [{ id: o.task }]);
  await api(runner, o.path + "/claim", {});
  for (const [index, store] of o.stores.entries()) {
    await o.ready(store);
    assert.equal((await o.pickup(store)).status, index === 0 ? "assigned" : "picked_up");
  }
  const proofPhotoUrl = await o.uploadProof();
  const done = await api(runner, o.path + "/complete", { proofPhotoUrl });
  assert.equal(done.status, "delivered");
  const delivered = await api(buyer, "/orders/" + o.id);
  assert.equal(delivered.fulfillmentStatus, "delivered");
  assert.equal(delivered.deliveryStatus, "delivered");
  assert.equal(delivered.deliveryProofUrl, proofPhotoUrl);
  assert.deepEqual(delivered.merchantOrders.map(m => m.kitchenStatus), ["completed", "completed"]);
  const items = await db.many(
    `SELECT merchant_order_id, pickup_status, dropoff_status, delivery_proof_url
       FROM delivery_items WHERE task_id=$1 AND order_id=$2`, [o.task, o.id],
  );
  assert.deepEqual(items.map(i => i.merchant_order_id).sort(), o.stores.map(m => m.id).sort());
  for (const item of items) {
    assert.equal(item.pickup_status, "picked_up");
    assert.equal(item.dropoff_status, "delivered");
    assert.equal(item.delivery_proof_url, proofPhotoUrl);
  }
  const photos = await db.many("SELECT id FROM delivery_proofs WHERE order_id=$1", [o.id]);
  assert.deepEqual(photos.map(p => "/api/v1/delivery-proofs/" + p.id), [proofPhotoUrl]);
  const messages = await api(buyer, "/messages");
  assert.deepEqual(messages.items.map(m => [m.orderId, m.messageId, m.type, m.photoUrl]),
    [[o.id, done.messageId, "order_delivered", proofPhotoUrl]]);
  assert.equal((await db.many(
    "SELECT event_id FROM outbox_events WHERE event_type='delivery.completed' AND aggregate_id=$1", [o.task],
  )).length, 1);
});
test("A06-2 multi-store pickup, replay and one ledger posting after restart", async (t) => {
  const { api, db, order, restart } = await setup(t);
  const { path, stores, ready, pickup, uploadProof } = await order(hot, true);
  const claim = () => api(runner, path + "/claim", {}, 200, "POST", "claim");
  assert.deepEqual(await claim(), await claim());
  const { items } = await api(runner, path);
  const finish = path + "/complete";
  const proofPhotoUrl = await uploadProof();
  await pickup(stores[0], 409);
  await ready(stores[0]);
  await pickup(stores[0]);
  await api(runner, finish, { proofPhotoUrl }, 409);
  await ready(stores[1]);
  await pickup(stores[1]);
  await api(other, finish, { proofPhotoUrl }, 403);
  await api(runner, path + "/items/unknown/complete", { proofPhotoUrl }, 404);
  await restart();
  const done = () => api(runner, finish, { proofPhotoUrl }, 200, "POST", "done");
  await Promise.all([done(), done()]);
  await api(
    runner,
    path + "/items/" + items[1].itemId + "/complete",
    { proofPhotoUrl },
    409,
  );
  assert.deepEqual((await api(buyer, "/messages")).items.map(m => m.photoUrl), [proofPhotoUrl]);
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
  const { path, finish } = await picked();
  for (const key of ["a", "a", "b", "c", "d", "e"])
    await api(runner, finish, {}, 400, "POST", key);
  await restart();
  await api(runner, path + "/exception", { reason: "无人接收" });
  const { items: [exception] } = await api(runner, trips);
  assert.equal(exception.status, "exception");
  assert.equal(exception.tasks[0].status, "exception");
  assert.equal(exception.tasks[0].pickedStores.length, 1);
  assert.equal(
    (
      await db.one(
        "SELECT count(*)::int n FROM audit_logs WHERE action='delivery.missing_proof'",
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
  const { id, path, finish, uploadProof } = await picked();
  const proofPhotoUrl = await uploadProof();
  await api(runner, path + "/depart", {});
  const { refundId } = await api(buyer, "/orders/" + id + "/refund", {
    reason: "test",
  });
  await api(runner, finish, { proofPhotoUrl }, 409);
  await api(admin, "/admin/refunds/" + refundId + "/approve", {
    reason: "test",
  });
  await api(runner, finish, { proofPhotoUrl }, 409);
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
    const proofPhotoUrl = await o.uploadProof();
    const finish = (status) =>
      api(
        runner,
        o.path + "/items/" + items[0].itemId + "/complete",
        { proofPhotoUrl },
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
  const { id, finish, uploadProof } = await picked();
  const proofPhotoUrl = await uploadProof();
  const [done] = await Promise.all([
    api(runner, finish, { proofPhotoUrl }, [200, 409]),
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

async function refund(api, o) {
  const reason = "cancel test";
  const { refundId } = await api(buyer, "/orders/" + o.id + "/refund", { reason });
  await api(admin, "/admin/refunds/" + refundId + "/approve", { reason });
}
async function deliver(api, o, picked = false) {
  if (!picked) {
    await o.ready(o.stores[0]);
    await o.pickup(o.stores[0]);
  }
  const { items } = await api(runner, o.path);
  const proofPhotoUrl = await o.uploadProof();
  const path = o.path + "/items/" + items[0].itemId + "/complete";
  for (const status of [200,409]) await api(runner,path,{proofPhotoUrl},status);
}
test("A06-2 recover the current quote after a pre-lock refund and API restart", async t => {
  const { api, db, order, pid, restart, codes } = await setup(t);
  const cancelled = await order(), remaining = await order();
  const claim = await api(runner, trips, { taskIds: [cancelled.task, remaining.task] });
  assert.deepEqual([claim.orderCount, claim.rewardFen], [2, 260]);
  await refund(api, cancelled);
  await remaining.ready(remaining.stores[0]);

  const oldPid = pid();
  await restart();
  assert.notEqual(pid(), oldPid);
  const actorId = "run_demo_001";
  const { token } = await api(null, "/auth/workbench", { role: "runner", actorId });
  assert.ok(token);
  const { items } = await api(token, trips);
  assert.equal(items.length, 1);
  const [trip] = items;
  assert.equal(trip.tripId, claim.tripId);
  assert.deepEqual([trip.status, trip.orderCount, trip.rewardFen], ["open", 1, 150]);
  assert.deepEqual(trip.tasks.map(task => task.orderId), [remaining.id]);
  await db.withTransaction(async tx => {
    await tx.query("SET TRANSACTION READ ONLY");
    const actor = await tx.one('SELECT runner_id AS "runnerId", campus_id AS "campusId" FROM runner_trips');
    const result = await route(tx, "GET", trips, null, { ...actor, role: "runner" });
    assert.deepEqual(result, { items });
  });
  const [task] = trip.tasks;
  const [store] = task.pendingStores;
  const path = "/deliveries/" + task.taskId;
  await api(token, path + "/pickup", {
    merchantOrderId: store.merchantOrderId, orderNo: remaining.orderNo,
  });
  const [locked] = (await api(token, trips)).items;
  assert.deepEqual([locked.status, locked.orderCount, locked.rewardFen], ["locked", 1, 150]);
  const uploaded = await api(token, "/uploads/delivery-proof", {
    taskId: task.taskId,
    contentType: "image/png",
    dataBase64: TINY_PNG_B64,
  });
  const finish = path + "/items/" + store.itemId + "/complete";
  const body = { proofPhotoUrl: uploaded.proofPhotoUrl };
  const done = await api(token, finish, body, 200, "POST", "refund-finish");
  assert.equal(done.status, "delivered");
  assert.deepEqual(await api(token, finish, body, 200, "POST", "refund-finish"), done);
  await api(token, finish, body, 409);
  assert.deepEqual(await api(token, trips), { items: [] });
  assert.deepEqual(await db.many(
    `SELECT settlement_key,counterparty_id,amount_fen::int,live_payout
       FROM settlement_entries WHERE entry_type='runner_payable'`,
  ), [{
    settlement_key: "trip:runner_payable:" + trip.tripId, counterparty_id: actorId,
    amount_fen: 150, live_payout: false,
  }]);
});

test("A06-2 open trips use current tiers, locked and exception trips keep the snapshot", async t => {
  const { api, db, order } = await setup(t);
  const o = await order(hot, true);
  const { tripId } = await api(runner, o.path + "/claim", {});
  const check = async (status, rewardFen) => {
    const { items } = await api(runner, trips);
    assert.equal(items.length, 1);
    const [trip] = items;
    assert.deepEqual([trip.tripId, trip.status, trip.orderCount, trip.rewardFen],
      [tripId, status, 1, rewardFen]);
    return trip.tasks;
  };
  await check("open", 150);
  // Test-only revisions. A higher revision for another tier must not affect this trip.
  await db.query(`INSERT INTO runner_trip_fee_tiers(channel,pricing_revision,order_count,reward_fen)
    VALUES ('hot_food',2,1,175),('hot_food',3,2,280),('convenience',4,1,125)`);
  const [task] = await check("open", 175);
  assert.equal(task.pendingStores.length, 2);
  assert.deepEqual(await db.one("SELECT reward_fen,pricing_revision FROM runner_trips"),
    { reward_fen: 150, pricing_revision: 1 });
  await o.ready(o.stores[0]);
  await o.pickup(o.stores[0]);
  await db.query(`INSERT INTO runner_trip_fee_tiers(channel,pricing_revision,order_count,reward_fen)
    VALUES ('hot_food',5,1,190)`);
  await check("locked", 175);
  await refund(api, o);
  assert.deepEqual(await check("exception", 175), []);
});

test("B01 pre-lock refund leaves one payable", async t => {
  const { api, db, order } = await setup(t);
  const a = await order(), b = await order();
  await api(runner,trips,{taskIds:[a.task,b.task]});
  await refund(api,a);
  await deliver(api,b);
  assert.deepEqual(await db.one("SELECT status, (SELECT count(*)::int FROM settlement_entries WHERE settlement_key LIKE 'trip:runner_payable:%' AND amount_fen=150) AS paid FROM runner_trips"),{status:"completed",paid:1});
});
test("B01 empty open trip closes without payable",async t=>{
 const {api,order,db}=await setup(t);
 const a=await order(),b=await order();
 await api(runner,trips,{taskIds:[a.task,b.task]});
 await refund(api,a);await refund(api,b);
 assert.equal((await db.one("SELECT status FROM runner_trips")).status,"cancelled");
 assert.deepEqual(await api(runner,trips),{items:[]});
 assert.equal(await db.one("SELECT * FROM settlement_entries WHERE entry_type='runner_payable'"),null);
});

test("M02 lost response, retry and owner rotation after API restart",async t=>{
 const {api,db,restart,login,picked}=await setup(t);
 const {quoteId}=await api(buyer,"/checkout/quote",basket(hot));
 const create=()=>api(buyer,"/orders",{quoteId,agreed:true},200,"POST","lost");
 const original=await create();
 await restart();
 const retry=await create();
 assert.equal(retry.orderId,original.orderId);
 assert.equal(retry.deliveryCode,undefined);
 const path="/orders/"+retry.orderId+"/delivery-code/rotate";
 await api(null,path,{},401);
 for(const actor of [runner,admin,"mock-merchant-mer_hot_a",(await login("another")).token]) await api(actor,path,{},403);
 const rotate=()=>api(buyer,path,{},200,"POST","rotate");
 const fresh=await rotate();
 assert.match(fresh.deliveryCode,/^\d{4}$/);
 assert.notEqual(fresh.deliveryCode,original.deliveryCode);
 assert.equal((await rotate()).deliveryCode,undefined);
 const o=await picked();
 await api(runner,o.finish,{},400);
 const next=await api(buyer,"/orders/"+o.id+"/delivery-code/rotate",{});
 const proofPhotoUrl = await o.uploadProof();
 await restart();
 await api(runner,o.finish,{proofPhotoUrl});
 for (const table of ["idempotency_keys","outbox_events","orders","audit_logs"])
 assert.equal(await db.one("SELECT 1 FROM "+table+" x WHERE to_jsonb(x)::text LIKE $1 LIMIT 1",['%"'+next.deliveryCode+'"%']),null);
 assert.deepEqual(await db.one("SELECT count(*) FILTER(WHERE action='delivery.missing_proof')::int errors,count(*) FILTER(WHERE action='delivery.rotate')::int rotations FROM audit_logs"),{errors:1,rotations:2});
});

for(const mode of ["assigned","picked_up","delivering","cancel"]) test("M04 exception review "+mode,async t=>{
 const {api,db,order,picked}=await setup(t);
 const o=mode==="assigned"?await order():await picked();
 if(mode==="assigned") await api(runner,o.path+"/claim",{});
 if(mode==="delivering") await api(runner,o.path+"/depart",{});
 await api(runner,o.path+"/exception",{reason:"联系中断"});
 const path="/admin"+o.path+"/resume",body={reason:"已联系顾客"};
 await api(runner,path,body,403);
 await api(admin,path,{},400);
 if(mode==="cancel"){
 await refund(api,o);
 await api(admin,path,body,409);
 assert.equal((await db.one("SELECT status FROM delivery_tasks")).status,"cancelled");
 }else{
 assert.equal((await api(admin,path,body)).status,mode);
 await api(admin,path,body,409);
 assert.equal((await db.one("SELECT summary FROM audit_logs WHERE action='delivery.resume'")).summary,body.reason);
 await deliver(api,o,mode!=="assigned");
 assert.equal((await db.one("SELECT status FROM runner_trips")).status,"completed");
 }
 assert.equal((await db.many("SELECT * FROM settlement_entries WHERE entry_type='runner_payable'")).length,mode==="cancel"?0:1);
});

for(const mode of ["four","three","channel","pickup"]) test("M03 concurrent append "+mode,async t=>{
 const {api,db,order}=await setup(t);
 const n=mode==="four"?4:mode==="three"?3:1,size=mode==="three"?2:1;
 const all=[];
 for(let i=0;i<n+2*size;i++) all.push(await order(mode==="channel"&&i===n+size?shop:hot));
 const ids=all.map(o=>o.task);
 const {tripId}=await api(runner,trips,{taskIds:ids.slice(0,n)});
 const append=i=>api(runner,trips,{taskIds:ids.slice(i,i+size),tripId},[200,409]);
 const first=all[0],race=mode==="pickup";
 if(race)await first.ready(first.stores[0]);
 const results=await Promise.all([append(n),race?first.pickup(first.stores[0]):append(n+size)]);
 if(!race)assert.equal(results.filter(Boolean).length,1);
 if(mode==="channel")assert.ok(results[0]);
 const count=n+(results[0]||!race?size:0);
 if(race)await api(runner,all.at(-1).path+"/claim",{tripId},409);
 const tasks=await db.many("SELECT id,channel FROM delivery_tasks WHERE trip_id=$1",[tripId]);
 assert.equal(tasks.length,count);
 assert.ok(tasks.every(row=>row.channel===hot));
 const tier=await db.one("SELECT reward_fen,pricing_revision FROM runner_trip_fee_tiers WHERE order_count=$1 AND channel=$2 ORDER BY pricing_revision DESC LIMIT 1",[count,hot]);
 assert.deepEqual(await db.one("SELECT order_count,reward_fen,pricing_revision FROM runner_trips"),{order_count:count,...tier});
 assert.equal((await db.many("SELECT event_id FROM outbox_events WHERE event_type='delivery.claimed'")).length,count);
 for(const o of all)if(tasks.some(row=>row.id===o.task))await deliver(api,o,race&&o===first);
 assert.deepEqual(await db.many("SELECT amount_fen::int FROM settlement_entries WHERE entry_type='runner_payable'"),[{amount_fen:Number(tier.reward_fen)}]);
});

test("M04 locked delivery code recovers through audited resume",async t=>{
 const {api,db,picked}=await setup(t);
 const o=await picked();
 for(const key of ["x1","x2","x3","x4","x5"])
 await api(runner,o.finish,{},400,"POST",key);
 await api(runner,o.path+"/exception",{reason:"联系中断"});
 await api(admin,"/admin"+o.path+"/resume",{reason:"已重新联系顾客"});
 const proofPhotoUrl = await o.uploadProof();
 await api(runner,o.finish,{proofPhotoUrl});
 assert.equal((await db.one("SELECT status FROM runner_trips")).status,"completed");
 assert.equal((await db.many("SELECT * FROM settlement_entries WHERE entry_type='runner_payable'")).length,1);
 assert.equal((await db.many("SELECT * FROM customer_messages WHERE order_id=$1",[o.id])).length,1);
});

for (const backend of ["Mock","PG"]) test("M01 two-store HTTP contract "+backend,async t=>{
 let api;
 if(backend==="PG")({api}=await setup(t));
 else{
 const server=await require("../../mock/server").start(0);
 t.after(()=>server.close());
 api=async(token,path,body,status=200)=>{
 const response=await fetch("http://127.0.0.1:"+server.address().port+"/api/v1"+path,{method:body?"POST":"GET",headers:{"content-type":"application/json",authorization:"Bearer "+token,"idempotency-key":randomUUID()},body:JSON.stringify(body)});
 const result=await response.json();
 assert.equal(response.status,status,path+result.code);
 return result.data;
 };
 }
 const {quoteId}=await api(buyer,"/checkout/quote",basket(hot,true));
 const created=await api(buyer,"/orders",{quoteId,agreed:true});
 const orderPath="/orders/"+created.orderId;
 const {paymentId}=await api(buyer,orderPath+"/pay",{payChannel:"wechat_mock"});
 await api(buyer,"/mock/payments/"+paymentId+"/succeed",{});
 const stores=(await api(admin,orderPath)).merchantOrders;
 assert.equal(stores.length,2);
 for(const m of stores){
 const token="mock-merchant-"+m.merchantId;
 const p="/merchant/orders/"+m.merchantOrderId;
 if(m.kitchenStatus==="pending")await api(token,p+"/accept",{});
 await api(token,p+"/ready",{});
 }
 const {items:[task]}=await api(runner,"/deliveries/available");
 const path="/deliveries/"+task.taskId;
 await api(runner,path+"/claim",{});
 const items=(backend==="PG"?await api(runner,path):(await api(runner,orderPath)).task).items;
 assert.equal(items.length,2);
 const up = await api(runner, "/uploads/delivery-proof", { taskId: task.taskId, contentType: "image/png", dataBase64: TINY_PNG_B64 });
 const proof={proofPhotoUrl: up.proofPhotoUrl};
 const finish=(i,status)=>api(runner,path+"/items/"+items[i].itemId+"/complete",proof,status);
 const orderNo = created.orderNo ?? (await api(buyer,orderPath)).orderNo;
 for(const [index,m] of stores.entries()){
 await api(runner,path+"/pickup",{merchantOrderId:m.merchantOrderId,orderNo});
 if(!index)await finish(0,409);
 }
 assert.equal((await finish(0,200)).status,"delivered");
 await finish(1,409);
 assert.equal((await api(buyer,orderPath)).fulfillmentStatus,"delivered");
});
