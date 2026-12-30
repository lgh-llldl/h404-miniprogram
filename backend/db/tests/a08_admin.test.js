"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { setup } = require("./workbench_server");
const admin = "mock-admin-adm_demo",
  buyer = "mock-customer-usr_customer_demo",
  merchant = "mock-merchant-mer_hot_a",
  runner = "mock-runner-run_demo_001";
const reason = "isolated test",
  channel = "hot_food",
  shop = "convenience",
  pricing = "/admin/pricing";
const read = (api, ch = channel) => api(admin, pricing + "?channel=" + ch);
const change = (changes, expectedRevision = 1) => ({
  channel,
  changes,
  expectedRevision,
  reason,
});
async function versions(api, type, id) {
  const row = (await api(admin, "/admin/" + type)).items.find(
    (x) => (x.skuId || x.role_id || x.id) === id,
  );
  return { expectedVersion: row.version, expectedSkuVersion: row.skuVersion };
}
test("A08 identity, closed gates, validation", async (t) => {
  const { api, db } = await setup(t);
  for (const token of [null, buyer, merchant, runner])
    await api(
      token,
      pricing,
      { ...change({ deliveryFeeFen: 50 }), role: "admin" },
      token ? 403 : 401,
    );
  for (const changes of [
    { memberPriceFen: 0 },
    { minSubtotalFen: -1 },
    { deliveryFeeFen: 1.1 },
    { memberDurationDays: "2" },
    { phoneMinutes: 3 },
    { memberDeliveryFeeFen: 101 },
    { livePayment: true },
    { autoVoiceCall: true },
    { noodleServiceFeeFen: 100 },
    {},
  ])
    await api(admin, pricing, change(changes), 400);
  await api(
    admin,
    pricing,
    { ...change({ etaMinutes: 15 }), reason: " " },
    400,
  );
  assert.equal((await read(api)).history.length, 1);
  await api(
    admin,
    "/merchant/settings/accept-mode",
    { merchantId: "mer_hot_a", acceptMode: "manual" },
    400,
    "PATCH",
  );
  const session = await api(admin, "/auth/workbench", { role: "admin" });
  await api(session.token, "/auth/logout", {});
  await api(session.token, pricing, change({ etaMinutes: 15 }), 401);
  await db.query("UPDATE user_roles SET active=false WHERE role='admin'");
  await api(admin, pricing, null, 401);
});
test("A08 defaults, simultaneous revisions, scheduled activation, SIGKILL, revert", async (t) => {
  const { api, restart } = await setup(t);
  for (const ch of [channel, shop]) {
    const v = (await read(api, ch)).current;
    assert.deepEqual(
      [
        v.minSubtotalFen,
        v.deliveryFeeFen,
        v.memberPriceFen,
        v.memberDurationDays,
        v.memberMinSubtotalFen,
        v.memberDeliveryFeeFen,
        v.noodleFreeUsesPerPeriod,
        v.noodleServiceFeeFen,
        v.phoneMinutes,
      ],
      ch === channel
        ? [1500, 100, 399, 30, 0, 0, null, null, null]
        : [750, 50, 399, 30, 0, 0, 5, 100, null],
    );
  }
  const attempts = await Promise.all(
    [30, 40].map((etaMinutes) =>
      api(admin, pricing, change({ etaMinutes }), [200, 409]),
    ),
  );
  assert.equal(attempts.filter(Boolean).length, 1);
  const quote = () =>
    api(buyer, "/checkout/quote", {
      channel,
      addressId: "addr_demo_001",
      items: [{ skuId: "sku_hot_a_800", quantity: 2 }],
    });
  const future = {
    ...change(
      {
        deliveryFeeFen: 75,
        memberDeliveryFeeFen: 35,
        timeoutMinutes: 5,
        phoneMinutes: 10,
      },
      2,
    ),
    effectiveAt: new Date(Date.now() + 1200).toISOString(),
  };
  const send = () => api(admin, pricing, future, 200, "POST", "schedule-key");
  assert.equal((await send()).revision, 3);
  const pending = await read(api);
  assert.equal(pending.current.deliveryFeeFen, 100);
  assert.deepEqual([pending.current.revision, pending.history[0].revision], [2, 3]);
  const plan = async (ch) =>
    (await api(buyer, "/membership/plans")).plans.find((x) => x.channel === ch);
  assert.match((await plan(channel)).summary, /免配送/);
  const original = await quote();
  assert.equal(original.totalFen, 1700);
  await restart();
  await send();
  await new Promise((r) => setTimeout(r, 1250));
  assert.equal((await read(api)).current.deliveryFeeFen, 75);
  assert.match((await plan(channel)).summary, /0.35元/);
  assert.equal((await quote()).totalFen, 1675);
  await api(buyer, "/orders", { quoteId: original.quoteId }, 409);
  await api(admin, pricing, {
    channel,
    expectedRevision: 3,
    revertRevision: 1,
    reason,
  });
  const { current, history } = await read(api);
  assert.equal(current.deliveryFeeFen, 100);
  assert.equal(history.length, 4);
  await api(admin, pricing, {
    ...change({
      noodleFreeUsesPerPeriod: 7,
      memberDurationDays: 10,
      memberPriceFen: 500,
      noodleServiceFeeFen: 150,
      memberDeliveryFeeFen: 50,
      memberMinSubtotalFen: 500,
    }),
    channel: shop,
  });
  assert.match((await plan(channel)).summary, /免配送/);
  assert.match((await plan(shop)).benefits[2].text, /7次.*1.5元/);
  const pass = await api(buyer, "/membership/purchases", {
    channel: shop,
    agreed: true,
  });
  assert.deepEqual(
    [pass.priceFen, pass.durationSeconds, pass.freeUses],
    [500, 864000, 7],
  );
  assert.equal((await read(api)).current.memberPriceFen, 399);
  await api(admin, pricing, {
    channel: shop,
    expectedRevision: 2,
    revertRevision: 1,
    reason,
  });
  const payment = await api(
    buyer,
    "/membership/purchases/" + pass.purchaseId + "/pay",
    { payChannel: "wechat_mock" },
  );
  await api(buyer, "/mock/payments/" + payment.paymentId + "/succeed", {});
  assert.match((await plan(shop)).summary, /5次/);
  await api(admin, pricing, {
    ...change({ minSubtotalFen: 0, deliveryFeeFen: 0, memberPriceFen: 1 }, 3),
    channel: shop,
  });
  const memberQuote = await api(buyer, "/checkout/quote", {
    channel: shop,
    addressId: "addr_demo_001",
    items: [{ skuId: "sku_conv_test_750", quantity: 1 }],
  });
  assert.deepEqual(
    [
      memberQuote.deliverySavingFen,
      memberQuote.minimumSubtotalFen,
      memberQuote.deliveryFeeFen,
    ],
    [0, 0, 0],
  );
  const cycle = (await api(buyer, "/membership/purchases")).items[0];
  assert.equal(cycle.remainingFreeNoodleUses, 7);
  assert.equal(
    Date.parse(cycle.expiresAt) - Date.parse(cycle.paidAt),
    864000000,
  );
});
test("A08 live SKU, store binding, audit, order and payable snapshots, intervention", async (t) => {
  const { api, db } = await setup(t);
  const skuId = "new-08",
    product = {
      skuId,
      productId: "p08",
      channel,
      merchantId: "mer_hot_a",
      categoryId: "a",
      categoryName: "新品",
      name: "test",
      inventory: 10,
      priceFen: 1600,
      create: true,
      reason,
      status: "on_sale",
    };
  const save = async (b, status) => api(admin, "/admin/products",
    b.create ? b : { ...await versions(api, "products", skuId), ...b }, status);
  const listed = async () =>
    (await api(buyer, "/products?channel=" + channel)).items.find(
      (x) => x.skuId === skuId,
    );
  await save({ create: true, skuId, reason }, 400);
  for (const field of ["priceFen", "inventory"])
    await save({ ...product, [field]: 10000001 }, 400);
  await save({ ...product, specLabel: "" });
  assert.equal((await listed()).salePriceFen, 1600);
  await save(product, 409);
  for (const patch of [
    { priceFen: -1 },
    { inventory: 1.2 },
    { priceFen: "3" },
    { merchantId: "missing" },
    { role: "admin" },
  ])
    await save({ skuId, reason, ...patch }, 400);
  const quote = () =>
    api(buyer, "/checkout/quote", {
      channel,
      addressId: "addr_demo_001",
      items: [{ skuId, quantity: 1 }],
    });
  const q = await quote();
  const { orderId: id } = await api(buyer, "/orders", { quoteId: q.quoteId });
  await api(admin, "/admin/finance/price", { skuId, priceFen: 400, expectedRevision: 0, reason });
  const pay = await api(buyer, "/orders/" + id + "/pay", {
    payChannel: "wechat_mock",
  });
  await api(buyer, "/mock/payments/" + pay.paymentId + "/succeed", {});
  const snapshot = () =>
    db.one(
      "SELECT (SELECT jsonb_agg(p) FROM payments p) payments,to_jsonb(o) o,to_jsonb(i) i,to_jsonb(q) q,(SELECT jsonb_agg(e) FROM settlement_entries e) ledger FROM orders o JOIN order_items i ON i.order_id=o.id JOIN quotes q ON q.id=o.quote_id",
    );
  const old = await snapshot();
  assert.ok(old.ledger);
  await save({ skuId, reason, status: "off_sale" });
  assert.equal(
    (await api(admin, "/admin/products")).items.find((x) => x.skuId === skuId)
      .status,
    "off_sale",
  );
  assert.equal(await listed(), undefined);
  const edited = await save({
    skuId,
    reason,
    status: "on_sale",
    categoryId: "b",
    categoryName: "other",
    inventory: 4,
    priceFen: 1800,
    merchantId: "mer_hot_b",
  });
  assert.deepEqual(
    [edited.categoryId, edited.inventory, edited.merchantId],
    ["b", 4, "mer_hot_b"],
  );
  const item = await listed();
  assert.deepEqual(
    [item.salePriceFen, item.categoryId, item.merchantId],
    [1800, "b", "mer_hot_b"],
  );
  await api(admin, pricing, change({ deliveryFeeFen: 120 }));
  assert.equal((await quote()).totalFen, 1920);
  const mark = await api(admin, "/admin/exceptions", {
    id,
    reason,
    action: "mark",
  });
  const note = await api(admin, "/admin/exceptions", {
    id,
    reason,
    action: "note",
    expectedVersion: mark.version,
  });
  await api(
    admin,
    "/admin/exceptions",
    { id, reason, action: "resolve", expectedVersion: mark.version },
    409,
  );
  await api(admin, "/admin/exceptions", { id, reason, action: "resolve" }, 400);
  await api(admin, "/admin/exceptions", { id, reason, action: "resolve", expectedVersion: note.version });
  await api(admin, "/admin/exceptions", { id, action: "mark" }, 400);
  for (const path of [
    "payments",
    "refunds",
    "memberships",
    "deliveries",
    "exceptions",
    "orders",
  ]) {
    const { items } = await api(admin, "/admin/" + path);
    if (path === "payments")
      assert.ok(
        items.some(
          (x) =>
            x.id === pay.paymentId &&
            x.order_id === id &&
            x.amount_fen === 1700,
        ),
      );
    if (path === "deliveries")
      assert.ok(items.some((x) => x.order_id === id && x.channel === channel));
    if (path === "exceptions")
      assert.deepEqual(
        items.map((x) => [x.order_id, x.status, x.note]),
        [[id, "resolved", reason]],
      );
    if (path === "orders") assert.equal(items.length, 1);
    if (["refunds", "memberships"].includes(path)) assert.deepEqual(items, []);
  }
  const log = (await api(admin, "/admin/audit")).items.find(
    (x) => x.business_id === skuId && x.after_diff.priceFen === 1800,
  );
  assert.deepEqual(
    [log.before_diff.priceFen, log.before_diff.status, log.after_diff.status],
    [1600, "off_sale", "on_sale"],
  );
  assert.ok(
    (await api(admin, "/admin/finance/ledger")).prices.some(
      (x) => x.sku_id === skuId && x.price_fen === 400,
    ),
  );
  assert.deepEqual(await snapshot(), old);
  await audits(api, 7);
});
async function audits(api, n) {
  const { items } = await api(admin, "/admin/audit");
  assert.equal(items.length, n);
  for (const a of items)
    assert.ok(
      a.actor_id === "adm_demo" &&
        a.created_at &&
        a.summary === reason &&
        a.before_diff &&
        a.after_diff,
    );
}
test("A08 store settings, staff, runner review, caps, rates and sheets", async (t) => {
  const { api, db } = await setup(t);
  const edit = async (path, b, status) =>
    api(admin, "/admin/" + path, { ...b.id && await versions(api, path, b.id), reason, ...b }, status);
  const id = "mer_hot_a";
  for (const businessHours of [
    ["24:00", "25:00"],
    ["12:00", "10:00"],
  ])
    await edit("merchants", { id, businessHours }, 400);
  const m = await edit("merchants", {
    id,
    businessHours: ["08:00", "20:00"],
    name: "fixture",
    capacity: 10,
    acceptMode: "manual",
  });
  assert.deepEqual(
    [m.name, m.capacity_limit, m.accept_mode, m.accept_mode_version],
    ["fixture", 10, "manual", 2],
  );
  for (const patch of [
    { merchantId: "mer_hot_b" },
    { enabled: false },
    { unbind: true },
  ])
    await edit("staff", { id: "demo_mer_hot_a", ...patch });
  await api(merchant, "/auth/me", null, 401);
  for (const decision of ["reject", "approve"]) {
    const app = await api(buyer, "/auth/role-applications", { role: "runner" });
    const result = await edit("role-applications/" + app.id + "/" + decision, {
      campusId: "campus_demo",
    });
    assert.equal(
      result.status,
      decision === "approve" ? "approved" : "rejected",
    );
  }
  const rid = "demo_run_demo_001";
  await edit("runners", { id: rid, orderCap: 6 }, 400);
  await edit("runners", { id: rid, orderCap: 2, enabled: false });
  await api(runner, "/auth/me", null, 401);
  await edit("runners", { id: rid, enabled: true });
  assert.equal(
    (await db.one("SELECT order_cap FROM runners WHERE id='run_demo_001'"))
      .order_cap,
    2,
  );
  await assert.rejects(
    db.query(
      "INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status) VALUES('too-many','run_demo_001','campus_demo','hot_food',3,330,1,'open')",
    ),
    { code: "23514" },
  );
  for (const ch of [channel, shop]) {
    const rates = (
      await db.many(
        "SELECT reward_fen FROM runner_trip_fee_tiers WHERE channel=$1 ORDER BY order_count",
        [ch],
      )
    ).map((x) => x.reward_fen);
    assert.deepEqual(
      rates,
      ch === channel ? [150, 260, 330, 400, 450] : [120, 200, 270, 320, 350],
    );
    await edit("finance/rates", {
      expectedRevision: 1,
      channel: ch,
      rates: rates.map((x) => x + 1),
    });
  }
  assert.deepEqual((await api(admin, "/admin/finance/sheets")).items, []);
  await api(admin, "/admin/finance/ledger");
  await audits(api, 6);
});

test("A08 inventory aggregation, opening hours and legacy quotes", async (t) => {
  const { api, db } = await setup(t);
  const skuId = "sku_hot_a_800";
  const stock = async (inventory) =>
    api(admin, "/admin/products", { ...await versions(api, "products", skuId), skuId, reason, inventory });
  const quote = (quantities, status = 200) =>
    api(
      buyer,
      "/checkout/quote",
      {
        channel,
        addressId: "addr_demo_001",
        items: quantities.map((quantity) => ({ skuId, quantity })),
      },
      status,
    );
  await stock(0);
  await quote([2], 400);
  await stock(1);
  await quote([2], 400);
  await quote([1, 1], 400);
  const row = await stock(8);
  const hours = async (businessHours) =>
    api(admin, "/admin/merchants", { ...await versions(api, "merchants", "mer_hot_a"), id: "mer_hot_a", reason, businessHours });
  const { local_hour } = await db.one(
    "SELECT extract(hour from now() AT TIME ZONE 'Asia/Shanghai')::int AS local_hour",
  );
  await hours(local_hour === 0 ? ["12:00", "13:00"] : ["00:00", "01:00"]);
  await quote([2], 400);
  await hours(null);
  async function legacy() {
    const { quoteId } = await quote([2]);
    await db.query(
      "UPDATE quotes SET pricing_snapshot=pricing_snapshot-'schemaVersion' #- '{pricing,configSnapshot}' #- '{pricing,items,0,specLabel}' WHERE id=$1",
      [quoteId],
    );
    return { quoteId };
  }
  await api(buyer, "/orders", await legacy());
  await api(admin, "/admin/products", { skuId, reason, expectedVersion: row.version, inventory: 20 }, 400);
  await api(
    admin,
    "/admin/products",
    { skuId, reason, expectedVersion: row.version, expectedSkuVersion: row.skuVersion, inventory: 20 },
    409,
  );
  const stale = await legacy();
  await api(admin, "/admin/products", { skuId, reason, expectedVersion: row.version, priceFen: 900 });
  await api(buyer, "/orders", stale, 409);
});

test("A08 concurrent resource edits reject stale writers without audit", async (t) => {
  const { api } = await setup(t);
  for (const [type, id, field, values] of [
    ["products", "sku_hot_a_800", "inventory", [80, 120]],
    ["merchants", "mer_hot_a", "capacity", [1, 2]],
    ["staff", "demo_mer_hot_a", "enabled", [true, false]],
    ["runners", "demo_run_demo_001", "orderCap", [2, 3]],
  ]) {
    const path = "/admin/" + type;
    const row = (await api(admin, path)).items.find(
      (x) => (x.skuId || x.role_id || x.id) === id,
    );
    await api(admin, path, { [type === "products" ? "skuId" : "id"]: id,
      reason, expectedSkuVersion: row.skuVersion, [field]: values[0] }, 400);
    const results = await Promise.all(
      values.map((value) =>
        api(
          admin,
          path,
          {
            [type === "products" ? "skuId" : "id"]: id,
            reason,
            expectedVersion: row.version, expectedSkuVersion: row.skuVersion,
            [field]: value,
          },
          [200, 409],
        ),
      ),
    );
    assert.equal(results.filter(Boolean).length, 1);
  }
  await audits(api, 4);
  const current = await versions(api, "merchants", "mer_hot_a");
  const retry = (capacity) =>
    api(
      admin,
      "/admin/merchants",
      { ...current, id: "mer_hot_a", reason, capacity },
      capacity === 3 ? 200 : 409,
      "POST",
      "store-key-08",
    );
  const saved = await retry(3);
  assert.deepEqual(await retry(3), saved);
  await retry(4);
  await audits(api, 5);
});

test("A08 both channels preserve historical task pay across rate changes", async (t) => {
  const { api, db } = await setup(t);
  for (const [ch, skuId, rates] of [
    [channel, "sku_hot_a_800", [150, 260, 330, 400, 450]],
    [shop, "sku_conv_test_750", [120, 200, 270, 320, 350]],
  ]) {
    async function purchase() {
      const { quoteId } = await api(buyer, "/checkout/quote", {
        channel: ch,
        addressId: "addr_demo_001",
        items: [{ skuId, quantity: 2 }],
      });
      const { orderId } = await api(buyer, "/orders", { quoteId });
      const { paymentId } = await api(buyer, "/orders/" + orderId + "/pay", {
        payChannel: "wechat_mock",
      });
      await api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
    }
    await purchase();
    await api(admin, "/admin/finance/rates", {
      expectedRevision: 1,
      channel: ch,
      rates: rates.map((n) => n + 1),
      reason,
    });
    await purchase();
    const tasks = await db.many(
      "SELECT quoted_reward_fen,pricing_revision FROM delivery_tasks WHERE channel=$1 ORDER BY pricing_revision",
      [ch],
    );
    assert.deepEqual(
      tasks.map((x) => [x.quoted_reward_fen, x.pricing_revision]),
      [
        [rates[0], 1],
        [rates[0] + 1, 2],
      ],
    );
  }
});

test("A05 disable and reapproval invalidate A08 runner edits", async (t) => {
  const { api } = await setup(t);
  const approve = async () => {
    const app = await api(buyer, "/auth/role-applications", { role: "runner" });
    return api(admin, "/admin/role-applications/" + app.id + "/approve", { campusId: "campus_demo", reason });
  };
  const { roleId: id } = await approve();
  const stale = (v) => api(admin, "/admin/runners", { id, reason, enabled: true, ...v }, 409);
  const initial = await versions(api, "runners", id);
  await api(admin, "/admin/roles/" + id + "/disable", { ...initial, reason });
  await stale(initial);
  const disabled = await versions(api, "runners", id);
  await approve();
  await stale(disabled);
});

for (const [ch, fee, quantity, delivery, minimum, noodleQty = 0] of [
  [channel, 0, 2, false, false],
  [channel, 50, 2, false, false],
  [channel, 0, 1, false, true],
  [channel, null, 2, true, false],
  [shop, null, 1, true, false],
  [shop, 0, 2, false, false, 1],
]) {
  test(`A08 refund benefits ${ch} fee=${fee} qty=${quantity}`, async (t) => {
    const { api, db } = await setup(t);
    if (fee !== null) await api(admin, pricing, {
      ...change({ deliveryFeeFen: fee, memberDeliveryFeeFen: fee }), channel: ch,
    });
    async function pay(path) {
      const p = await api(buyer, path + "/pay", { payChannel: "wechat_mock" });
      await api(buyer, "/mock/payments/" + p.paymentId + "/succeed", {});
    }
    const pass = await api(buyer, "/membership/purchases", { channel: ch, agreed: true });
    const path = "/membership/purchases/" + pass.purchaseId;
    await pay(path);
    const { quoteId } = await api(buyer, "/checkout/quote", {
      channel: ch, addressId: "addr_demo_001",
      noodleQty,
      items: [{ skuId: noodleQty ? "shop-noodles::普通桶" : ch === shop ? "sku_conv_test_750" : "sku_hot_a_800", quantity }],
    });
    const { orderId } = await api(buyer, "/orders", { quoteId });
    if (fee === 0 && ch === channel) await api(admin, pricing, change({ deliveryFeeFen: 100 }, 2));
    await pay("/orders/" + orderId);
    const m = await db.one("SELECT * FROM memberships WHERE purchase_id=$1", [pass.purchaseId]);
    assert.deepEqual([m.used_delivery_waiver, m.used_min_waiver, m.used_noodle_free], [delivery, minimum, false]);
    if (noodleQty) {
      const store = await db.one("SELECT id FROM merchant_orders WHERE order_id=$1", [orderId]);
      await api("mock-merchant-mer_conv", "/merchant/orders/" + store.id + "/ready", {});
      assert.equal((await db.one("SELECT used_noodle_free FROM memberships WHERE id=$1", [m.id])).used_noodle_free, true);
    }
    const refund = await api(buyer, path + "/refund", { reason });
    assert.equal(refund.status, delivery || minimum || noodleQty ? "pending_review" : "succeeded");
  });
}

test("Legacy admin writes respect A08 merchant and staff versions", async t => {
  const { api } = await setup(t);
  const id = "mer_hot_a";
  await api(admin, "/admin/merchants", { id, reason, expectedVersion: 1, acceptMode: "manual" });
  const patch = (expectedVersion, status) => api(admin, "/merchant/settings/accept-mode",
    { merchantId: id, reason, acceptMode: "auto", expectedVersion }, status, "PATCH");
  await patch(undefined, 400);
  await patch(1, 409);
  assert.equal((await api(merchant, "/merchant/settings")).acceptMode, "manual");
  const staff = "demo_mer_hot_a";
  const { expectedVersion } = await versions(api, "staff", staff);
  await api(admin, "/admin/staff", { id: staff, reason, merchantId: "mer_hot_b", expectedVersion });
  await api(admin, "/admin/roles/" + staff + "/binding", { merchantId: id, reason, expectedVersion }, 409);
});

test("Concurrent full rate edits have one winner and stale agreed prices fail", async t => {
  const { api, db, url } = await setup(t);
  const path = "/admin/finance/rates";
  const options = [[350,500,600,700,800], [300,550,600,700,800]];
  await api(admin, path, { channel, rates: options[0], reason }, 400);
  const results = await Promise.all(options.map(async rates => {
    const response = await fetch(url() + path, {
      method: "POST",
      headers: { authorization: "Bearer " + admin, "content-type": "application/json",
        "idempotency-key": require("node:crypto").randomUUID() },
      body: JSON.stringify({ channel, rates, reason, expectedRevision: 1 }),
    });
    const { code, data } = await response.json();
    if (response.status === 409) assert.equal(code, "VERSION_CONFLICT");
    else assert.equal(data.revision, 2);
    return response.status;
  }));
  assert.deepEqual([...results].sort(), [200, 409]);
  const rows = await db.many("SELECT reward_fen FROM runner_trip_fee_tiers WHERE channel=$1 AND pricing_revision>1 ORDER BY order_count", [channel]);
  assert.deepEqual(rows.map(r => r.reward_fen), options[results.indexOf(200)]);
  const price = { skuId: "sku_hot_a_800", priceFen: 300, reason, expectedRevision: 0 };
  await api(admin, "/admin/finance/price", price);
  await api(admin, "/admin/finance/price", { ...price, priceFen: 400 }, 409);
});

for (const [unit, current] of [[0,0], [100,200], [0,200]]) {
  test("Noodle service from " + unit + " to " + current, async t => {
    const { api, db } = await setup(t);
    const configure = (changes, rev) => api(admin, pricing, { ...change(changes, rev), channel: shop });
    await configure({ deliveryFeeFen: 0, memberDeliveryFeeFen: 0, noodleServiceFeeFen: unit, noodleFreeUsesPerPeriod: 1 }, 1);
    async function pay(path) {
      const { paymentId } = await api(buyer, path + "/pay", { payChannel: "wechat_mock" });
      await api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
    }
    const pass = await api(buyer, "/membership/purchases", { channel: shop, agreed: true });
    const path = "/membership/purchases/" + pass.purchaseId;
    await pay(path);
    const quote = () => api(buyer, "/checkout/quote", { channel: shop, addressId: "addr_demo_001",
      noodleQty: 1, items: [{ skuId: "shop-noodles::普通桶", quantity: 2 }] });
    if (!unit && current) await configure({ noodleServiceFeeFen: current }, 2);
    const q = await quote();
    const uses = unit ? 1 : 0;
    assert.deepEqual([q.noodleQty, q.noodleFreeQty, q.noodleServiceFeeFen, q.remainingFreeNoodleUses], [1, uses, 0, 1]);
    const { orderId } = await api(buyer, "/orders", { quoteId: q.quoteId });
    const ledger = () => db.many("SELECT action FROM entitlement_ledger WHERE order_id=$1", [orderId]);
    assert.equal((await ledger()).length, uses);
    await pay("/orders/" + orderId);
    const store = await db.one("SELECT id FROM merchant_orders WHERE order_id=$1", [orderId]);
    await api("mock-merchant-mer_conv", "/merchant/orders/" + store.id + "/ready", {});
    assert.equal((await db.one("SELECT noodle_service_qty FROM order_items WHERE order_id=$1", [orderId])).noodle_service_qty, 1);
    assert.equal((await ledger()).length, uses * 2);
    assert.equal((await db.one("SELECT used_noodle_free FROM memberships WHERE purchase_id=$1", [pass.purchaseId])).used_noodle_free, !!uses);
    if (unit) await configure({ noodleServiceFeeFen: current }, 2);
    const next = await quote();
    assert.deepEqual([next.remainingFreeNoodleUses, next.normalTotalFen - next.subtotalFen, next.noodleServiceFeeFen, next.noodleSavingFen],
      [1 - uses, current, unit, current - unit]);
    assert.equal((await api(buyer, path + "/refund", { reason })).status, current ? "pending_review" : "succeeded");
  });
}

test("A08 immediate pricing commit between first SELECT and response cannot mix revisions", async (t) => {
  const { db, api } = await setup(t);
  const { handle } = require("../pg_admin");
  const request = { channel, expectedRevision: 1, reason };
  await api(admin, pricing, request, 400);
  await api(admin, pricing, { ...request, changes: { etaMinutes: 15 }, revertRevision: 1 }, 400);
  const snapshot = await db.withTransaction(async (tx) => {
    let first = true;
    const intercept = (query) => async (...args) => {
      const result = await query(...args);
      if (first) {
        first = false;
        await api(admin, pricing, change({ deliveryFeeFen: 150 }));
      }
      return result;
    };
    return handle(null, { one: intercept(tx.one), many: intercept(tx.many) },
      { role: "admin" }, "pricing", new URLSearchParams({ channel }));
  });
  assert.equal(snapshot.current.revision, 1);
  assert.deepEqual(snapshot.history, [snapshot.current]);
  assert.equal((await read(api)).current.deliveryFeeFen, 150);
  await api(admin, pricing, change({ etaMinutes: 15 }, snapshot.history[0].revision), 409);
});

test("A08 pricing GET and plan see immediate commit after transaction start", async t => {
  const { db, api } = await setup(t);
  const { handle, plan } = require("../pg_admin");
  await db.withTransaction(async tx => {
    await tx.one("SELECT now()");
    await api(admin, pricing, change({ deliveryFeeFen: 150 }));
    const { current, history } = await handle(null, tx, { role: "admin" },
      "pricing", new URLSearchParams({ channel }));
    assert.deepEqual(current, history[0]);
    assert.equal(current.deliveryFeeFen, 150);
    assert.equal((await plan(tx, { channel })).rule_version, 2);
  });
});

test("A08 pricing patch waiting on channel lock preserves immediate changes", async t => {
  const { db, api } = await setup(t);
  const { handle } = require("../pg_admin");
  const write = (tx, body) => handle(null, tx, { role: "admin", actorId: "adm_demo" },
    "pricing", null, body, "pricing-lock-test", true);
  const started = Promise.withResolvers();
  const locked = Promise.withResolvers();
  const queued = Promise.withResolvers();
  await Promise.all([
    db.withTransaction(async waiting => {
      await waiting.one("SELECT now()");
      started.resolve();
      await locked.promise;
      const patch = write(waiting, change({ etaMinutes: 15 }, 2));
      queued.resolve();
      await patch;
    }).catch(err => { started.reject(err); queued.reject(err); throw err; }),
    db.withTransaction(async writer => {
      await started.promise;
      await write(writer, change({ deliveryFeeFen: 150 }));
      locked.resolve();
      await queued.promise;
    }).catch(err => { locked.reject(err); throw err; }),
  ]);
  const { current } = await read(api);
  assert.equal(current.revision, 3);
  assert.equal(current.deliveryFeeFen, 150);
});

test("A08 released stock above input cap survives price and status edits", async t => {
  const { api } = await setup(t);
  const skuId = "sku_hot_a_800";
  const { quoteId } = await api(buyer, "/checkout/quote", {
    channel, addressId: "addr_demo_001", items: [{ skuId, quantity: 2 }],
  });
  const { orderId } = await api(buyer, "/orders", { quoteId });
  const edit = async (patch, status = 200) => api(admin, "/admin/products",
    { skuId, reason, ...await versions(api, "products", skuId), ...patch }, status);
  await edit({ inventory: 10000000 });
  await api(buyer, "/orders/" + orderId + "/cancel", {});
  await edit({ inventory: 10000002 }, 400);
  assert.equal((await edit({ priceFen: 900 })).inventory, 10000002);
  assert.equal((await edit({ status: "off_sale" })).inventory, 10000002);
});
