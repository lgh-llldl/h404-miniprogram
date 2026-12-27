"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./workbench_server");

const a = "mock-merchant-mer_hot_a",
  b = "mock-merchant-mer_hot_b",
  customer = "mock-customer-usr_customer_demo",
  admin = "mock-admin-adm_demo";
const runner = "mock-runner-run_demo_001",
  other = "mock-runner-run_demo_002";
const path = "/events/outbox/";
async function fixture(t) {
  const ctx = await setup(t);
  const { api, db } = ctx;
  async function prepare(
    cross = false,
    buyer = customer,
    addressId = "addr_demo_001",
  ) {
    const { quoteId } = await api(buyer, "/checkout/quote", {
      addressId,
      channel: "hot_food",
      items: (cross ? ["a", "b"] : ["a"]).map((x) => ({
        skuId: "sku_hot_" + x + "_800",
        quantity: 2,
      })),
    });
    const { orderId } = await api(buyer, "/orders", { quoteId });
    const { paymentId } = await api(buyer, "/orders/" + orderId + "/pay", {
      payChannel: "wechat_mock",
    });
    return async (readBack = true) => {
      await api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
      if (!readBack) return;
      return db.many(
        "SELECT * FROM merchant_orders WHERE order_id=$1 ORDER BY merchant_id",
        [orderId],
      );
    };
  }
  const claim = async (token, pageSize = 50) =>
    (await api(token, path + "claim", { pageSize })).items;
  const finish = (token, item, status = 200, action = "ack") =>
    api(
      token,
      path + action,
      { eventId: item.event.eventId, leaseToken: item.leaseToken },
      status,
    );
  async function consume(token) {
    const events = [];
    for (const item of await claim(token)) {
      events.push(item.event);
      await finish(token, item);
    }
    return events;
  }
  return { ...ctx, prepare, claim, finish, consume };
}

test("A09 split, repeated payment, scoped consumption, revoke and forged acknowledgments", async (t) => {
  const { api, db, prepare, claim, finish, consume } = await fixture(t);
  const pay = await prepare(true);
  const [x, y] = await pay();
  await pay();
  for (const [token, m] of [
    [a, x],
    [b, y],
  ])
    await api(token, "/merchant/orders/" + m.id + "/ready", {});
  await db.query(
    `UPDATE outbox_events SET payload=payload || '{"contactName":"private","roomNo":"private","bedNo":"private","phone":"private","deliveryCode":"private"}'`,
  );
  const mine = await claim(a);
  assert.ok(mine.some((i) => i.event.subOrderId === x.id));
  assert.ok(mine.every((i) => i.event.merchantId === x.merchant_id));
  assert.doesNotMatch(JSON.stringify(mine), /private|13000000000/);
  await finish(b, mine[0], 409);
  const theirs = await consume(b);
  assert.ok(theirs.some((e) => e.subOrderId === y.id));
  assert.ok(theirs.every((e) => e.merchantId === y.merchant_id));
  const [open] = await claim(runner);
  assert.doesNotMatch(JSON.stringify(open), /private|13000000000/);
  await finish(other, open, 409);
  await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
    SELECT 'a09trip','run_demo_001',campus_id,channel,1,quoted_reward_fen,pricing_revision,'open' FROM delivery_tasks`);
  await db.query(
    "UPDATE delivery_tasks SET trip_id='a09trip',status='assigned',runner_id='run_demo_001',version=version+1",
  );
  assert.deepEqual(await claim(other), []);
  const assigned = (await consume(runner)).find(
    (e) => e.eventType === "delivery.claimed",
  );
  assert.equal(assigned.data.tripId, "a09trip");
  assert.ok(assigned.data.rewardFen > 0);
  await db.query(
    "UPDATE delivery_items SET dropoff_status='delivered',version=version+1",
  );
  await db.query(
    "UPDATE delivery_tasks SET status='delivered',version=version+1",
  );
  const all = await consume(admin);
  for (const [type, n] of Object.entries({
    "payment.succeeded": 1,
    "merchant.order_created": 2,
    "merchant.accepted": 2,
    "merchant.ready": 2,
    "delivery.claimed": 1,
    "delivery.completed": 1,
    "delivery.item_delivered": 2,
  }))
    assert.equal(
      all.filter((e) => e.eventType === type && e.parentOrderId === x.order_id)
        .length,
      n,
      type,
    );
  await api(customer, path + "claim", {}, 403);
  await api(null, path + "claim", {}, 401);
  await db.query(
    "UPDATE merchant_members SET active=false WHERE merchant_id='mer_hot_a'",
  );
  await api(a, path + "claim", {}, [401, 403]);
});

test("A09 contention, SIGKILL, pending and expired leases, stale and double ack", async (t) => {
  const { db, prepare, restart, claim, finish, consume } = await fixture(t);
  await (
    await prepare()
  )();
  const rows = (
    await Promise.all(Array.from({ length: 8 }, () => claim(admin, 1)))
  ).flat();
  assert.equal(new Set(rows.map((r) => r.event.eventId)).size, rows.length);
  const [first, second] = rows;
  const completed = await Promise.all(
    [1, 2].map(() => finish(admin, second, [200, 409])),
  );
  assert.equal(completed.filter(Boolean).length, 1);
  await finish(admin, second, 409);
  await (
    await prepare()
  )();
  await restart();
  const pending = await consume(admin);
  assert.ok(pending.length);
  assert.ok(
    pending.every((e) => !rows.some((i) => i.event.eventId === e.eventId)),
  );
  await db.query(
    "UPDATE outbox_deliveries SET lease_until=now()-interval '1 second' WHERE state='leased'",
  );
  const recovered = await claim(admin);
  const item = recovered.find((r) => r.event.eventId === first.event.eventId);
  assert.equal(item.attempts, 2);
  await finish(admin, first, 409);
  await finish(admin, item);
  assert.deepEqual(await claim(admin), []);
});

test("A09 exponential delay and dead letter", async (t) => {
  const { db, prepare, claim, finish } = await fixture(t);
  await (
    await prepare()
  )();
  const [item, ...rest] = await claim(admin);
  for (const i of rest) await finish(admin, i);
  let current = item;
  for (let n = 1; n <= 5; n++) {
    const result = await finish(admin, current, 200, "nack");
    assert.equal(result.attempts, n);
    assert.deepEqual(await claim(admin), []);
    if (n === 5) assert.equal(result.state, "dead");
    else {
      assert.ok(
        Date.parse(result.nextAttemptAt) - Date.now() >
          2 ** (n - 1) * 1000 - 800,
      );
      await db.query(
        "UPDATE outbox_deliveries SET next_attempt_at=now() WHERE state='retry'",
      );
      [current] = await claim(admin);
    }
  }
});

test("A09 delivery rollback, membership, admin and refund", async (t) => {
  const { api, db, prepare, consume } = await fixture(t);
  await api(customer, "/mock/membership/activate", { channel: "convenience" });
  const [m] = await (await prepare())();
  await assert.rejects(
    db.withTransaction(async (tx) => {
      await tx.query(
        "UPDATE delivery_tasks SET status='assigned',runner_id='run_demo_001'",
      );
      assert.ok(
        await tx.one(
          "SELECT 1 FROM outbox_events WHERE event_type='delivery.task_updated'",
        ),
      );
      throw Error("rollback");
    }),
    /rollback/,
  );
  assert.equal(
    (await db.one("SELECT status FROM delivery_tasks")).status,
    "unassigned",
  );
  await api(admin, "/admin/exceptions", {
    id: m.order_id,
    action: "mark",
    reason: "test",
  });
  await api(customer, "/orders/" + m.order_id + "/refund", { reason: "test" });
  const types = (await consume(admin)).map((e) => e.eventType);
  assert.ok(!types.includes("delivery.claimed"));
  for (const type of [
    "membership.activated",
    "admin.exception_updated",
    "refund.updated",
  ])
    assert.ok(types.includes(type), type);
});

test("A09 failed payment closes the order exactly once", async (t) => {
  const { api, db, prepare, consume } = await fixture(t);
  await prepare();
  const { id } = await db.one("SELECT id FROM payments");
  await api(customer, "/mock/payments/" + id + "/fail", {});
  const events = await consume(admin);
  for (const type of ["payment.exception", "order.cancelled"])
    assert.equal(events.filter((e) => e.eventType === type).length, 1);
});

test("A09 final expired lease goes dead and scoped consumer keys cannot be overridden", async (t) => {
  const { db, api, prepare, claim } = await fixture(t);
  await (
    await prepare()
  )();
  const { items } = await api(a, path + "claim", {
    consumer: admin,
    merchantId: "mer_hot_b",
  });
  assert.ok(
    items.length && items.every((i) => i.event.merchantId === "mer_hot_a"),
  );
  await db.query(
    "UPDATE outbox_deliveries SET attempts=5,lease_until=now()-interval '1 second'",
  );
  assert.deepEqual(await claim(a), []);
  assert.equal(
    (
      await db.one(
        "SELECT count(*)::int n FROM outbox_deliveries WHERE state='dead'",
      )
    ).n,
    items.length,
  );
  assert.ok((await claim(admin)).length > items.length);
});

test("A09 merchant timeout and rejection remain visible to the store and admin", async (t) => {
  const { api, db, prepare, consume } = await fixture(t);
  await api(
    a,
    "/merchant/settings/accept-mode",
    { acceptMode: "manual" },
    200,
    "PATCH",
  );
  const [m] = await (await prepare())();
  await db.query(
    "UPDATE merchant_orders SET created_at=now()-interval '2 hours'",
  );
  await db.query(`INSERT INTO business_config(config_key,scope_type,value_type,value_int,revision,effective_at)
    VALUES('merchant_accept_timeout_seconds','global','int',60,1,now())`);
  await require("../pg_orders")
    .createOrderPersistence({ db })
    .sweepMerchantAcceptTimeouts();
  await api(a, "/merchant/orders/" + m.id + "/reject", { reason: "test" });
  for (const user of [admin, a]) {
    const types = (await consume(user)).map((e) => e.eventType);
    for (const type of ["merchant.timeout", "merchant.rejected"])
      assert.ok(types.includes(type), type);
  }
});

test("B1 signed query mismatch and replay produce one exception", async t => {
  const { db, prepare } = await fixture(t);
  await prepare();
  const { createOrderPersistence, receiptFor } = require("../pg_orders");
  const service = createOrderPersistence({ db });
  const p = await db.one("SELECT * FROM payments");
  const receipt = { ...receiptFor(p, "succeeded"), amountFen: 1 };
  receipt.signature = require("../../mock/lib/commerce").signature(receipt);
  for (let i = 0; i < 2; i++)
    await assert.rejects(service.queryOrder(p.id, receipt), { code: "PAYMENT_AMOUNT_MISMATCH" });
  assert.equal((await db.many("SELECT * FROM payment_reconciliations")).length, 2);
  const events = await db.many("SELECT payload FROM outbox_events WHERE event_type='payment.exception'");
  assert.deepEqual(events.map(e => e.payload.code), ["amount_mismatch"]);
});

test("B2 recheck stale principals after merchant revocation, rebind and session loss", async t => {
  const { db, prepare, claim, finish } = await fixture(t);
  await (await prepare())();
  const [lease] = await claim(a, 1);
  const input = { eventId: lease.event.eventId, leaseToken: lease.leaseToken };
  const service = require("../pg_orders").createOrderPersistence({ db });
  const previous = process.env.H404_MOCK_FIXTURES;
  t.after(() => {
    if (previous === undefined) delete process.env.H404_MOCK_FIXTURES;
    else process.env.H404_MOCK_FIXTURES = previous;
  });
  process.env.H404_MOCK_FIXTURES = "1";
  const merchant = await service.authenticate(a);
  const deny = async () => {
    for (const action of ["claim", "ack", "nack"])
      await assert.rejects(service.consumeOutbox(merchant, action, input, a), { code: "FORBIDDEN" });
  };
  let ack;
  await db.withTransaction(async tx => {
    await tx.query("UPDATE merchant_members SET active=false WHERE merchant_id='mer_hot_a'");
    ack = finish(a, lease, 403);
    ack.catch(() => {}); // Assert the response after releasing the authorization lock.
    for (let i = 0; i < 200; i++) {
      if (await tx.one(`SELECT 1 FROM pg_locks WHERE NOT granted
        AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) LIMIT 1`)) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("ack did not wait for revocation");
  });
  await ack;
  await deny();
  await db.query("UPDATE merchant_members SET active=true,merchant_id='mer_hot_b' WHERE merchant_id='mer_hot_a'");
  await db.query("UPDATE user_roles SET scope_id='mer_hot_b' WHERE id=$1", [merchant.roleId]);
  await deny();
  assert.equal((await db.one("SELECT state FROM outbox_deliveries")).state, "leased");
  for (const token of [runner, admin]) {
    const actor = await service.authenticate(token);
    await db.query("UPDATE sessions SET revoked_at=now() WHERE role_id=$1", [actor.roleId]);
    await assert.rejects(service.consumeOutbox(actor, "claim", {}, token), { code: "FORBIDDEN" });
  }
});

test("B3 attach trip later without version change or duplicate v1 claim", async t => {
  const { db, prepare, consume } = await fixture(t);
  await (await prepare())();
  await db.query("UPDATE delivery_tasks SET status='assigned',runner_id='run_demo_001'");
  const first = await consume(admin);
  assert.ok(first.some(e => e.eventType === "delivery.task_updated" && e.status === "assigned"));
  assert.ok(!first.some(e => e.eventType === "delivery.claimed"));
  await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
    SELECT 'late',runner_id,campus_id,channel,1,quoted_reward_fen,pricing_revision,'open' FROM delivery_tasks`);
  for (const trip of ["late", null, "late"])
    await db.query("UPDATE delivery_tasks SET trip_id=$1", [trip]);
  const claims = (await consume(admin)).filter(e => e.eventType === "delivery.claimed");
  assert.equal(claims.length, 1);
  const schema = require("../../../docs/contracts/schemas/delivery.claimed.schema.json");
  for (const key of ["tripId", "tripOrderCount", "rewardFen"]) assert.ok(schema.required.includes(key));
  assert.deepEqual(require("../../mock/lib/schema").validate(schema, claims[0].data), []);
});

test("M1 combined purchase membership refund retains parent through review and completion", async t => {
  const { db, api, consume } = await fixture(t);
  const { quoteId } = await api(customer, "/checkout/quote", {
    channel: "hot_food", addressId: "addr_demo_001", buyPass: true,
    items: [{ skuId: "sku_hot_a_800", quantity: 2 }],
  });
  const { orderId } = await api(customer, "/orders", { quoteId, agreed: true });
  const { paymentId } = await api(customer, "/orders/" + orderId + "/pay", { payChannel: "wechat_mock" });
  await api(customer, "/mock/payments/" + paymentId + "/succeed", {});
  const { id } = await db.one("SELECT id FROM membership_purchases");
  const r = await api(customer, "/membership/purchases/" + id + "/refund", {});
  await api(admin, "/admin/refunds/" + r.refundId + "/approve", { reason: "test" });
  const events = (await consume(admin)).filter(e => e.eventType === "refund.updated");
  assert.ok(events.some(e => e.status === "pending_review"));
  assert.ok(events.some(e => e.status === "succeeded"));
  for (const e of events) {
    assert.equal(e.parentOrderId, orderId);
    assert.equal(e.subOrderId, null);
    assert.equal(e.businessType, "membership");
    assert.equal(e.data.membershipPurchaseId, id);
  }
});

test("M2 PROCESSING then repeated ABNORMAL with unchanged refund state", async t => {
  const { db, prepare, consume } = await fixture(t);
  await (await prepare())();
  const p = await db.one("UPDATE payments SET payment_no='WXTEST09' RETURNING *");
  await db.query(`INSERT INTO refunds(id,refund_no,order_id,payment_id,amount_fen,reason,channel,status)
    SELECT 'r09','R09',order_id,id,amount_fen,'test',channel,'refund_pending' FROM payments`);
  let status = "processing";
  const adapter = { provider: "wechat_v3", queryRefund: async input => ({
    ...input, status, channelRefundNo: "provider09", amountFen: p.amount_fen,
  }) };
  const service = require("../pg_orders").createOrderPersistence({ db, adapter });
  for (status of ["processing", "abnormal", "abnormal"])
    assert.equal((await service.syncRefund("r09")).status, "refund_pending");
  assert.equal((await db.one("SELECT channel_refund_no FROM refunds")).channel_refund_no, "provider09");
  const events = (await consume(admin)).filter(e => e.eventType === "refund.exception");
  assert.deepEqual(events.map(e => e.dedupeKey), ["refund.exception:r09:abnormal"]);
});

test("M3 missing pickup and dropoff exception have independent item events", async t => {
  const { db, prepare, consume } = await fixture(t);
  await (await prepare(true))();
  const item = await db.one("SELECT * FROM delivery_items LIMIT 1");
  await db.query("UPDATE delivery_items SET pickup_status='missing',dropoff_status='exception' WHERE id=$1", [item.id]);
  const events = (await consume(admin)).filter(e => e.aggregateId === item.id);
  assert.deepEqual(events.map(e => e.data.stage).sort(), ["dropoff", "pickup"]);
  for (const e of events) {
    assert.equal(e.data.taskId, item.task_id);
    assert.equal(e.parentOrderId, item.order_id);
    assert.equal(e.subOrderId, item.merchant_order_id);
  }
});

test("L1 claim requires the four extra fields only on the batch event", () => {
  const yaml = require("node:fs").readFileSync(require.resolve("../../../docs/contracts/openapi.yaml"), "utf8");
  const claim = yaml.split("    ClaimedEvent:")[1].split("    OutboxResult:")[0];
  assert.match(claim, /allOf:[\s\S]*event-envelope.schema.json[\s\S]*required: \[businessType, parentOrderId, subOrderId, status\]/);
  assert.match(claim, /OutboxBatch:[\s\S]*event:\s+\$ref: "#\/components\/schemas\/ClaimedEvent"/);
});
