"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { isolated } = require("./isolated");
async function setup(t, initial = "1", initialApp) {
  const { db, schema, pool } = await isolated(t);
  let child, port;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  async function restart(mode = "mock", fixtures = "1", app) {
    await stop();
    child = fork(require.resolve("./a05_process"), [schema], {
      env: {
        ...process.env,
        H404_WECHAT_LOGIN_MODE: mode,
        H404_WECHAT_APP_SECRET: "",
        H404_WECHAT_APP_ID: app,
        H404_MOCK_FIXTURES: fixtures,
        H404_DB_MODE: "postgres",
      },
    });
    [port] = await once(child, "message", { signal: AbortSignal.timeout(10000) });
  }
  t.after(stop);
  await restart("mock", initial, initialApp);
  async function api(token, path, body, status = 200, method = body ? "POST" : "GET") {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1" + path, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
        "x-request-id": "Tester-13000000000",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
    });
    const result = await res.json();
    assert.ok([status].flat().includes(res.status), res.status + path + JSON.stringify(result));
    return result.data;
  }
  return {
    api,
    db,
    restart,
    url: () => "http://127.0.0.1:" + port + "/api/v1",
    login: (code) => api(null, "/auth/wechat", { code }),
  };
}
const admin = "mock-admin-adm_demo",
  me = "/auth/me",
  bench = "/auth/workbench";
test("A05 concurrent identity, durable opaque sessions, logout, expiry and user status", async (t) => {
  const { api, db, restart, login } = await setup(t);
  const first = await Promise.all(Array.from({ length: 6 }, () => login("unique")));
  assert.equal(new Set(first.map((x) => x.userId)).size, 1);
  assert.equal(new Set(first.map((x) => x.token)).size, 6);
  const [a, b, c] = first;
  assert.equal((await login("customer")).userId, "usr_customer_demo");
  assert.notEqual((await login("other")).userId, a.userId);
  assert.equal(
    (await db.one("SELECT count(*)::int n FROM user_wechat_identities WHERE openid='unique'")).n,
    1,
  );
  await restart();
  assert.equal((await api(a.token, me)).userId, a.userId);
  await api(a.token, "/auth/logout", {});
  await api(a.token, me, null, 401);
  await db.query("UPDATE sessions SET expires_at=now() WHERE token_hash=$1", [
    require("node:crypto").createHash("sha256").update(b.token).digest("hex"),
  ]);
  await api(b.token, me, null, 401);
  await db.query("UPDATE users SET status='disabled' WHERE id=$1", [a.userId]);
  await api(c.token, me, null, 401);
  await restart("wechat");
  await api(null, "/auth/wechat", { code: "unused" }, 503);
  await api(admin, me, null, 401);
});
test("A05 admin review, rollback, restart, binding, role expiry and disable", async (t) => {
  const { api, db, restart, login } = await setup(t);
  const demo = await api(null, bench, { role: "runner", actorId: "run_demo_002" });
  await db.query("UPDATE user_roles SET active=false WHERE id=$1", [demo.roleId]);
  await api(demo.token, me, null, 401);
  const { token, userId } = await login("applicant");
  const apply = "/auth/role-applications",
    list = "/admin/role-applications";
  const { id } = await api(token, apply, { role: "merchant" });
  const approve = list + "/" + id + "/approve",
    body = { reason: "test", merchantId: "mer_hot_a" };
  await api(token, approve, body, 403);
  await api(null, bench, { role: "merchant", actorId: userId }, 403);
  await api(admin, approve, { ...body, merchantId: "unknown" }, 400);
  await db.query("ALTER TABLE audit_logs ADD CONSTRAINT stop_write CHECK(false) NOT VALID");
  await api(admin, approve, body, 500);
  await db.query("ALTER TABLE audit_logs DROP CONSTRAINT stop_write");
  const { roleId } = await api(admin, approve, body);
  const role = "/admin/roles/" + roleId;
  const work = () => api(token, bench, { role: "merchant" });
  const session = await work();
  await api(admin, role + "/binding", { ...body, merchantId: "mer_hot_b" });
  await api(session.token, me, null, 401);
  const next = await work();
  await restart();
  assert.equal((await api(next.token, me)).merchantId, "mer_hot_b");
  assert.equal((await api(admin, list)).items[0].status, "approved");
  const runner = await api(token, apply, { role: "runner" });
  await api(admin, list + "/" + runner.id + "/reject", { reason: "test" });
  const again = await api(token, apply, { role: "runner" });
  await api(admin, list + "/" + again.id + "/approve", { reason: "test", campusId: "campus_demo" });
  assert.equal((await api(token, bench, { role: "runner" })).campusId, "campus_demo");
  await db.query("UPDATE user_roles SET expires_at=now() WHERE id=$1", [roleId]);
  await api(next.token, me, null, 401);
  await api(admin, role + "/disable", { reason: "test" });
  await api(token, bench, { role: "merchant" }, 403);
  assert.equal(
    (
      await db.many(
        "SELECT * FROM audit_logs WHERE actor_id='adm_demo' AND before_diff IS NOT NULL AND after_diff IS NOT NULL",
      )
    ).length,
    5,
  );
});
test("A05 address snapshot, ownership, paid merchant and runner privacy", async (t) => {
  const { api, db, restart, login, url } = await setup(t);
  const { token: a, userId } = await login("owner"),
    { token: b, userId: otherId } = await login("other");
  const addr = await api(a, "/addresses", {
    buildingId: "building_demo_001",
    roomNo: "678",
    bedLabel: "bedX",
    contactName: "Tester",
    contactPhone: "13000000000",
  });
  const path = "/addresses/" + addr.addressId;
  const bad = { contactName: "", contactPhone: "bad" };
  for (const method of ["PATCH", "PUT"]) {
    await api(a, path + "/default", bad, 400, method);
    await api(a, path, bad, 400, method);
  }
  assert.deepEqual(await api(a, path + "/default", bad), { ...addr, isDefault: true });
  await restart();
  assert.equal((await api(a, path)).isDefault, true);
  await api(b, path, null, 403);
  await api(b, path, { roomNo: "111" }, 403, "PATCH");
  const input = {
    addressId: addr.addressId,
    channel: "hot_food",
    items: [{ skuId: "sku_hot_a_800", quantity: 2 }, { skuId: "sku_hot_b_800", quantity: 1 }],
  };
  const quote = "/checkout/quote";
  await api(b, quote, input, 403);
  const q = await api(a, quote, input);
  await api(b, "/orders", { quoteId: q.quoteId }, 403);
  for (const invalid of [null, false, 0, {}, "x".repeat(501)])
    await api(a, "/orders", { quoteId: q.quoteId, remark: invalid }, 400);
  const remark = "少辣另装-A05 678 bedX Tester 13000000000 building_demo_001 1号楼 123-45 67，联系人：张三，电话：13812345678，床位A，联系人王（少辣）/分开装，联系人（张三），宿舍：3栋 502室，联系人：张三加鸡蛋，宿舍聚会请多给几双筷子";
  const { orderId } = await api(a, "/orders", { quoteId: q.quoteId, remark });
  const order = "/orders/" + orderId;
  await api(b, order, null, 403);
  await api(b, order + "/cancel", {}, 403);
  await api(b, "/membership/me?userId=" + userId, null, 403);
  const purchase = await api(a, "/membership/purchases", { channel: "convenience", agreed: true });
  await api(b, "/membership/purchases/" + purchase.purchaseId + "/cancel", {}, 403);
  const { paymentId } = await api(a, order + "/pay", { payChannel: "wechat_mock" });
  await api(b, "/mock/payments/" + paymentId + "/succeed", {}, 403);
  await api(a, "/mock/payments/missing/succeed", {}, 404);
  await api(a, "/mock/payments/" + paymentId + "/succeed", {});
  const pending = await api(a, quote, input);
  await api(a, path, { roomNo: "222" }, 200, "PATCH");
  await api(a, path, undefined, 200, "DELETE");
  assert.equal((await api(a, "/addresses")).items.length, 0);
  await api(a, quote, input, 400);
  await api(a, "/orders", { quoteId: pending.quoteId }, 400);
  const snapshot = (await db.one("SELECT address_snapshot FROM orders WHERE id=$1", [orderId]))
    .address_snapshot;
  assert.deepEqual(snapshot, { ...addr, isDefault: true, snapshotSource: "order_created" });
  const readOrder = () => db.one("SELECT * FROM orders WHERE id=$1", [orderId]);
  const before = await readOrder();
  await assert.rejects(
    db.query("UPDATE orders SET customer_id=$1 WHERE id=$2", [otherId, orderId]),
    /immutable order address/,
  );
  assert.deepEqual(await readOrder(), before);
  await assert.rejects(db.query("UPDATE orders SET address_snapshot='{}'"), /immutable/);
  for (const actor of [a, admin])
    assert.deepEqual((await api(actor, order)).address, snapshot);
  for (const actor of [a, admin]) assert.equal((await api(actor, order)).items[0].remark, remark);
  function assertPrivate(view) {
    assert.doesNotMatch(JSON.stringify(view),
      /13000000000|building_demo|bedX|Tester|"678"|"[^"]*(address|dorm|building|room|bed|contact|phone|studentName)[^"]*":/i);
  }
  const merchant = "mock-merchant-mer_hot_a";
  const list = await api(merchant, "/merchant/orders");
  assertPrivate(list);
  assert.equal(list.items.length, 1);
  for (const view of [list.items[0], await api(merchant, order)]) {
    assertPrivate(view);
    assert.equal(view.orderId, orderId);
    assert.ok(view.pickupCode && view.kitchenStatus);
    assert.deepEqual(view.items.map(i => [i.merchantId, i.skuId, i.quantity, i.remark]),
      [["mer_hot_a", "sku_hot_a_800", 2, "少辣另装-A05 *** *** *** *** *** *** ***，联系人：***，电话：***，床位***，联系人***（少辣）/分开装，联系人（***），宿舍：***，联系人：***加鸡蛋，宿舍聚会请多给几双筷子"]]);
  }
  await api("mock-merchant-mer_conv", order, null, 403);
  assertPrivate(await api(merchant, "/events/outbox"));
  await db.query("UPDATE outbox_events SET request_id='Tester-13000000000', payload=payload || $1::jsonb WHERE merchant_id=$2",
    [{ remark, address: snapshot, contactPhone: addr.contactPhone }, "mer_hot_a"]);
  const events = await api(merchant, "/events/outbox");
  assert.ok(events.items.some(e => e.data.orderId === orderId));
  assert.ok(events.items.every(e => e.merchantId === "mer_hot_a"));
  assertPrivate(events);
  assert.doesNotMatch(JSON.stringify(events), /remark|少辣|张三|13812345678/);
  const stream = await fetch(url() + "/events/stream", {
    headers: { Authorization: "Bearer " + merchant }, signal: AbortSignal.timeout(4000)
  });
  const reader = stream.body.getReader();
  let frames = "";
  try {
    while (!frames.includes(orderId)) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      frames += Buffer.from(chunk.value).toString();
    }
    assertPrivate(frames);
    assert.doesNotMatch(frames, /remark|少辣|张三|13812345678/);
  } finally {
    await reader.cancel();
  }
  const r = "mock-runner-run_demo_001",
    other = "mock-runner-run_demo_002";
  await api(r, order, null, 403);
  await db.query(
    `INSERT INTO delivery_tasks(id,order_id,campus_id,channel,status,pricing_revision)
    SELECT 'task',id,campus_id,channel,'unassigned',pricing_revision FROM orders WHERE id=$1`,
    [orderId],
  );
  for (const url of [order, "/deliveries/task", "/deliveries/available"])
    assertPrivate(await api(r, url));
  await db.query("UPDATE delivery_tasks SET runner_id='run_demo_001',status='assigned'");
  for (const url of [order, "/deliveries/task"]) {
    await api(other, url, null, 403);
    assert.deepEqual((await api(r, url)).address, snapshot);
  }
});

test("A05 unset and explicit mock share identities and sessions, configured AppIDs isolate both", async (t) => {
  const { api, login, restart } = await setup(t, "0");
  const first = await login("shared");
  await restart("mock", "0", "mock");
  const alias = await login("shared");
  assert.equal(alias.userId, first.userId);
  assert.equal((await api(first.token, me)).userId, first.userId);
  await restart("mock", "0");
  assert.equal((await api(alias.token, me)).userId, first.userId);

  const sessions = new Map([[undefined, first]]);
  for (const app of ["stub-a", "stub-b", "mock:stub-a"]) {
    await restart("mock", "0", app);
    const session = await login("shared");
    for (const other of sessions.values()) assert.notEqual(session.userId, other.userId);
    sessions.set(app, session);
  }
  for (const [app, current] of sessions) {
    await restart("mock", "0", app);
    assert.equal((await login("shared")).userId, current.userId);
    for (const session of sessions.values())
      await api(session.token, me, null, session === current ? 200 : 401);
  }
});

test("A05 deleted fixed customer session can only be seeded in its original namespace", async (t) => {
  const { api, db, restart } = await setup(t, "0");
  const fixed = "mock-customer-usr_customer_demo";
  await api(fixed, me);
  await db.query("DELETE FROM sessions WHERE role_id='role_customer_demo'");
  await api(fixed, me, null, 401);
  await restart("mock", "0", "stub-b");
  await api(fixed, me, null, 401);
  await restart("mock", "0", "mock");
  assert.equal((await api(fixed, me)).userId, "usr_customer_demo");
});

for (const [initial, next] of [["stub-a", undefined], [undefined, "stub-a"]]) {
  test(`A05 demo customer stays in first namespace ${initial || "default"}`, async (t) => {
    const { api, login, restart } = await setup(t, "0", initial);
    const fixed = "mock-customer-usr_customer_demo";
    const demo = await login("customer");
    assert.equal(demo.userId, "usr_customer_demo");
    assert.equal((await api(fixed, me)).userId, demo.userId);
    assert.ok((await api(fixed, "/addresses")).items.length);
    await restart("mock", "1", initial);
    const role = { role: "merchant" };
    const { id } = await api(fixed, "/auth/role-applications", role);
    await api(admin, "/admin/role-applications/" + id + "/approve", {
      reason: "test", merchantId: "mer_hot_a",
    });
    const merchant = await api(demo.token, bench, role);
    await restart("mock", "0", next);
    for (const token of [fixed, demo.token, merchant.token]) await api(token, me, null, 401);
    const other = await login("customer");
    assert.notEqual(other.userId, demo.userId);
    assert.deepEqual((await api(other.token, "/addresses")).items, []);
    await api(other.token, bench, role, 403);
    await restart("mock", "0", initial);
    await api(other.token, me, null, 401);
    await api(fixed, bench, role);
  });
}

test("A05 same mock code isolates addresses and approved roles across AppIDs", async (t) => {
  const { api, login, restart } = await setup(t);
  const first = await login("shared");
  const address = await api(first.token, "/addresses", {
    buildingId: "building_demo_001", roomNo: "678", bedLabel: "bedX",
    contactName: "Tester", contactPhone: "13000000000",
  });
  const role = { role: "merchant" };
  const { id } = await api(first.token, "/auth/role-applications", role);
  await api(admin, "/admin/role-applications/" + id + "/approve", {
    reason: "test", merchantId: "mer_hot_a",
  });
  await api(first.token, bench, role);
  const users = new Set([first.userId]);
  for (const app of ["stub-a", "stub-b"]) {
    await restart("mock", "0", app);
    const other = await login("shared");
    assert.ok(!users.has(other.userId));
    users.add(other.userId);
    assert.deepEqual((await api(other.token, "/addresses")).items, []);
    await api(other.token, bench, role, 403);
  }
  await restart();
  const original = await login("shared");
  assert.equal(original.userId, first.userId);
  assert.equal((await api(original.token, "/addresses")).items[0].addressId, address.addressId);
  await api(original.token, bench, role);
});

test("A05 fixture opt-in and environment isolation", async (t) => {
  const { api, db, login, restart } = await setup(t, "0");
  assert.equal((await db.one("SELECT count(*)::int n FROM sessions WHERE fixture")).n, 0);
  const customer = await login("normal");
  await api("mock-customer-usr_customer_demo", me);
  for (const role of ["merchant", "runner", "admin"]) {
    await api(null, bench, { role, actorId: "adm_demo" }, 401);
    await api(customer.token, bench, { role }, 403);
  }
  await restart();
  const demo = await api(null, bench, { role: "admin", actorId: "adm_demo" });
  await restart("mock", "0");
  for (const token of [admin, demo.token, "mock-merchant-mer_hot_a", "mock-runner-run_demo_001"])
    await api(token, me, null, 401);
  await restart("mock", "0", "stub-a");
  await api(customer.token, me, null, 401);
  const mock = await login("normal");
  await restart("wechat", "0", "stub-a");
  await api(mock.token, me, null, 401);
  const wx = await login("stub");
  await api(wx.token, me);
  await restart("wechat", "0", "stub-b");
  await api(wx.token, me, null, 401);
  await restart("mock", "0", "stub-a");
  await api(wx.token, me, null, 401);
  await api(mock.token, me);
});

test("A05 config revisions and atomic audit", async (t) => {
  const { api, db, restart, login } = await setup(t);
  const patch = (key, value, status = 200, token = admin, reason = "test") =>
    api(token, "/admin/config/" + key, { value, reason }, status, "PATCH");
  for (const key of [
    "liveMerchantFulfillment",
    "liveMembershipBilling",
    "livePayment",
    "liveSettlement",
    "autoVoiceCall",
    "productionPublish",
  ])
    await patch(key, true, 403);
  await patch("demo", 1, 403, (await login("customer")).token);
  await patch("demo", 1, 400, admin, " ");
  await patch("demo", 1);
  await db.query("ALTER TABLE audit_logs ADD CONSTRAINT stop_write CHECK(false) NOT VALID");
  await patch("demo", 2, 500);
  await db.query("ALTER TABLE audit_logs DROP CONSTRAINT stop_write");
  await patch("demo", 3);
  await restart();
  assert.deepEqual(
    (
      await db.many("SELECT value_int::int v FROM business_config WHERE config_key='demo' ORDER BY revision")
    ).map((x) => x.v),
    [1, 3],
  );
  const row = await db.one(
    "SELECT * FROM audit_logs WHERE action='config.patch' AND business_id='demo' AND after_diff->>'revision'='2'",
  );
  assert.equal(row.actor_id, "adm_demo");
  assert.ok(row.created_at);
  assert.equal(row.summary, "test");
  assert.equal(+row.before_diff.value_int, 1);
  assert.equal(+row.after_diff.value_int, 3);
});

test("A05 concurrent login, rebind, revoke and reapproval", async (t) => {
  const { api, db, login, restart } = await setup(t);
  const { token, userId } = await login("race");
  const body = { role: "merchant" },
    reason = "test";
  async function approve(extra = {}) {
    const { id } = await api(token, "/auth/role-applications", body);
    return api(admin, "/admin/role-applications/" + id + "/approve", {
      reason,
      merchantId: "mer_hot_a",
      ...extra,
    });
  }
  const { roleId } = await approve();
  const path = "/admin/roles/" + roleId;
  const old = await api(token, bench, body);
  const [session] = await Promise.all([
    api(token, bench, body),
    api(admin, path + "/binding", { reason, merchantId: "mer_hot_b" }),
  ]);
  await api(session.token, me, null, session.merchantId === "mer_hot_a" ? 401 : 200);
  const next = await api(token, bench, body);
  const [last] = await Promise.all([
    api(token, bench, body, [200, 403]),
    api(admin, path + "/revoke", { reason }),
  ]);
  await approve({ validFrom: new Date(Date.now() + 86400000) });
  await api(token, bench, body, 403);
  await api(admin, path + "/revoke", { reason });
  await approve();
  await restart("mock", "0");
  for (const s of [old, next, last].filter((x) => x?.token)) await api(s.token, me, null, 401);
  assert.equal((await api(token, me)).userId, userId);
  assert.equal((await api(token, bench, body)).merchantId, "mer_hot_a");
  assert.ok(
    await db.one(
      `SELECT 1 FROM user_roles r JOIN role_applications p ON p.role_id=r.id
    JOIN merchant_members m ON m.user_id=r.user_id AND m.merchant_id=r.scope_id
    JOIN audit_logs l ON l.business_id=p.id AND l.action='role-applications.approve'
    WHERE r.id=$1 AND r.user_id=$2 AND r.active AND m.active AND p.status='approved' LIMIT 1`,
      [roleId, userId],
    ),
  );
});

async function paidOrder({ api, login }) {
  const { token, addressId } = await login("customer");
  const { quoteId } = await api(token, "/checkout/quote", {
    addressId,
    channel: "hot_food",
    items: [{ skuId: "sku_hot_a_800", quantity: 2 }],
  });
  const { orderId } = await api(token, "/orders", { quoteId });
  const { paymentId } = await api(token, "/orders/" + orderId + "/pay", { payChannel: "wechat_mock" });
  await api(token, "/mock/payments/" + paymentId + "/succeed", {});
  return { token, orderId };
}

test("A05 refund approval audit and rollback", async (t) => {
  const ctx = await setup(t);
  const { db, api } = ctx;
  const { token, orderId } = await paidOrder(ctx);
  await db.query("UPDATE merchant_orders SET kitchen_status='accepted' WHERE order_id=$1", [orderId]);
  const { refundId } = await api(token, "/orders/" + orderId + "/refund", { reason: "test" });
  const path = "/admin/refunds/" + refundId + "/approve";
  const body = { reason: "approved in test" };
  await db.query("ALTER TABLE audit_logs ADD CONSTRAINT stop_write CHECK(false) NOT VALID");
  await api(admin, path, body, 500);
  assert.equal((await db.one("SELECT status FROM refunds WHERE id=$1", [refundId])).status, "pending");
  assert.equal(
    (await db.one("SELECT payment_status FROM orders WHERE id=$1", [orderId])).payment_status,
    "refund_pending",
  );
  await db.query("ALTER TABLE audit_logs DROP CONSTRAINT stop_write");
  await api(admin, path, body);
  const row = await db.one("SELECT * FROM audit_logs WHERE business_id=$1 AND action='refund.approve'", [
    refundId,
  ]);
  assert.equal(row.actor_id, "adm_demo");
  assert.equal(row.summary, body.reason);
  assert.ok(row.created_at && row.request_id);
  assert.deepEqual(row.before_diff, { status: "pending" });
  assert.deepEqual(row.after_diff, { status: "succeeded" });
});

test("A05 runner polling and SSE resume after claim and cancellation", async (t) => {
  const ctx = await setup(t);
  const { api, db, url } = ctx;
  const runner = "mock-runner-run_demo_001";
  for (const id of ["keep", "lost"]) {
    const { orderId } = await paidOrder(ctx);
    await db.query(
      `INSERT INTO delivery_tasks(id,order_id,campus_id,channel,status,pricing_revision)
      SELECT $1,id,campus_id,channel,'unassigned',pricing_revision FROM orders WHERE id=$2`,
      [id, orderId],
    );
  }
  const emit = (id, task, v) =>
    db.query(
      `INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,payload,dedupe_key,status,request_id)
    VALUES($1,'delivery.task_opened',1,'delivery_task',$2,$3,$4,$1,'pending','Tester-13000000000')`,
      [id, task, v, { taskId: task, buildingHint: "B1", roomNo: "private-room",
        contactPhone: "private-phone", extra: { deliveryCode: "private-code" } }],
    );
  await emit("early", "keep", 1);
  await emit("cursor", "lost", 1);
  const poll = async (suffix) => (await api(runner, "/events/outbox" + suffix)).items.map((e) => e.eventId);
  assert.doesNotMatch(JSON.stringify(await api(runner, "/events/outbox")), /Tester|13000000000/);
  const summary = { taskId: "keep" };
  assert.deepEqual((await api(runner, "/events/outbox")).items[0].data, summary);
  assert.deepEqual(await poll(""), ["early", "cursor"]);
  await db.query("UPDATE delivery_tasks SET status='assigned',runner_id='run_demo_002' WHERE id='lost'");
  await emit("hidden", "lost", 2);
  await emit("later", "keep", 2);
  for (const status of ["assigned", "cancelled"]) {
    if (status === "cancelled")
      await db.query("UPDATE delivery_tasks SET status='cancelled' WHERE id='lost'");
    assert.deepEqual(await poll("?afterEventId=cursor"), ["later"]);
    const res = await fetch(url() + "/events/stream", {
      headers: { Authorization: "Bearer " + runner, "Last-Event-ID": "cursor" },
      signal: AbortSignal.timeout(4000),
    });
    const reader = res.body.getReader();
    let data = "";
    try {
      while (!/id: later[\s\S]*?\r?\n\r?\n/.test(data)) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        data += Buffer.from(chunk.value).toString();
      }
      const frame = data.split(/\r?\n\r?\n/).find(part => part.includes("id: later"));
      assert.deepEqual(JSON.parse(frame.match(/^data: (.+)$/m)[1]).data, summary);
      assert.doesNotMatch(data, /Tester|13000000000|private-|id: (early|hidden|cursor)/);
    } finally {
      await reader.cancel();
    }
  }
});
