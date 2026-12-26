"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  fixture,
  basket,
  buyer,
  admin,
  merchant,
  runner,
  hot,
  shop,
  reason,
} = require("./a10_fixture");
const { setup } = require("./workbench_server");
test("A10 scheduled buyPass uses confirmed config through activation", async (t) => {
  const { api, db, pay } = await fixture(t);
  const { quoteId } = await api(buyer, "/checkout/quote", {
    ...basket(),
    buyPass: true,
  });
  const {
    pricing_snapshot: { pricing },
  } = await db.one("SELECT pricing_snapshot FROM quotes WHERE id=$1", [
    quoteId,
  ]);
  const snapshot = pricing.configSnapshot;
  await api(admin, "/admin/pricing", {
    channel: hot,
    expectedRevision: 1,
    changes: { memberPriceFen: 567, memberDurationDays: 21 },
    effectiveAt: new Date(Date.now() + 1100).toISOString(),
    reason,
  });
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(
    (await api(admin, "/admin/pricing?channel=" + hot)).current.memberPriceFen,
    567,
  );
  const id = await pay(quoteId);
  assert.deepEqual(
    await db.one(
      "SELECT price_fen,rule_version,benefit_snapshot,membership_status FROM membership_purchases WHERE order_id=$1",
      [id],
    ),
    {
      price_fen: pricing.passFen,
      rule_version: snapshot.revision,
      benefit_snapshot: snapshot,
      membership_status: "active",
    },
  );
});
for (const channel of [hot, shop])
  test(
    "A10 " +
      channel +
      " paid pass, ready, PG delivery HTTP closed, SQL trip and mock settlement",
    async (t) => {
      const { complete, settle } = await fixture(t);
      await complete(channel);
      const sheets = await settle();
      assert.equal(sheets.length, channel === hot ? 3 : 2);
      assert.equal(
        sheets
          .filter((x) => x.owner_id !== "run_demo_001")
          .reduce((n, s) => n + Number(s.total_fen), 0),
        600,
      );
    },
  );
test("A10 role spoofing, forged totals, refund and revoked admin", async (t) => {
  const { api, db, pay } = await fixture(t);
  for (const token of [buyer, merchant, runner])
    await api(token, "/admin/pricing", { role: "admin" }, 403);
  const input = basket();
  input.items[0].priceFen = 1;
  const { quoteId } = await api(buyer, "/checkout/quote", {
    ...input,
    totalFen: 1,
    deliveryFeeFen: 0,
  });
  const id = await pay(quoteId);
  const r = await api(buyer, "/orders/" + id + "/refund", {
    reason,
    amountFen: 1,
    refundFen: 1,
  });
  assert.equal(r.amountFen, 1700);
  assert.equal(r.status, "succeeded");
  await db.query("UPDATE user_roles SET active=false WHERE role='admin'");
  await api(admin, "/admin/pricing?channel=" + hot, null, 401);
});
test("A10 PG loopback rate limit", async (t) => {
  const { api, url } = await setup(t, "1", undefined, false, {
    H404_PG_REQUESTS_PER_MINUTE: "1",
  });
  await api(buyer, "/products?channel=" + hot);
  const r = await fetch(url() + "/products?channel=" + hot, {
    headers: { "x-forwarded-for": "192.0.2.1" },
  });
  assert.equal(r.status, 429);
  assert.equal((await r.json()).code, "RATE_LIMITED");
});