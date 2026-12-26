"use strict";
const assert = require("node:assert/strict");
const { setup } = require("./workbench_server");
const buyer = "mock-customer-usr_customer_demo",
  admin = "mock-admin-adm_demo",
  runner = "mock-runner-run_demo_001",
  merchant = "mock-merchant-mer_hot_a";
const hot = "hot_food",
  shop = "convenience";
const reason = "A10 isolated fixture";
function basket(channel = hot, cross = false) {
  return {
    channel,
    addressId: "addr_demo_001",
    items: (channel === shop
      ? ["sku_conv_test_750"]
      : cross
        ? ["sku_hot_a_800", "sku_hot_b_800"]
        : ["sku_hot_a_800"]
    ).map((skuId) => ({ skuId, quantity: cross ? 1 : 2 })),
  };
}
async function fixture(t, context) {
  const ctx = context ?? await setup(t);
  const { api, db } = ctx;
  await api(
    merchant,
    "/merchant/settings/accept-mode",
    { merchantId: "mer_hot_a", acceptMode: "manual" },
    200,
    "PATCH",
  );
  async function pay(quoteId) {
    const { orderId } = await api(buyer, "/orders", {
      quoteId,
      agreed: true,
      totalFen: 1,
    });
    const { paymentId } = await api(buyer, "/orders/" + orderId + "/pay", {
      payChannel: "wechat_mock",
    });
    const callback = () =>
      api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
    await Promise.all([callback(), callback()]);
    return orderId;
  }
  async function complete(channel) {
    const cross = channel === hot;
    const input = basket(channel, cross);
    for (const { skuId } of input.items)
      await api(admin, "/admin/finance/price", {
        skuId,
        priceFen: 300,
        reason,
        expectedRevision: 0,
      });
    const { quoteId } = await api(buyer, "/checkout/quote", {
      ...input,
      buyPass: true,
    });
    const id = await pay(quoteId);
    const stores = await db.many(
      "SELECT * FROM merchant_orders WHERE order_id=$1",
      [id],
    );
    assert.equal(stores.length, input.items.length);
    for (const m of stores) {
      const token = "mock-merchant-" + m.merchant_id;
      const path = "/merchant/orders/" + m.id + "/";
      if (m.kitchen_status === "pending") {
        await api(token, path + "accept", {});
        await api(token, path + "accept", {}, 409);
      }
      const ready = await api(token, path + "ready", {});
      assert.doesNotMatch(
        JSON.stringify([ready, await api(token, "/merchant/orders")]),
        /phone|roomNo|bedNo|contactName|address|deliveryCode/i,
      );
    }
    const task = await db.one(
      "SELECT * FROM delivery_tasks WHERE order_id=$1",
      [id],
    );
    assert.equal(task.status, "unassigned");
    for (const path of [
      "trips",
      task.id + "/claim",
      task.id + "/pickup",
      task.id + "/items/x/complete",
    ])
      await api(runner, "/deliveries/" + path, {}, 404);
    await db.query(
      "INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status) VALUES($1,'run_demo_001','campus_demo',$2,1,1,1,'open')",
      [id, channel],
    );
    const claim = () =>
      db.query(
        "UPDATE delivery_tasks SET trip_id=$1,runner_id='run_demo_001',status='assigned',claimed_at=now() WHERE order_id=$1 AND status='unassigned'",
        [id],
      );
    assert.equal(
      (await Promise.all([claim(), claim()])).reduce(
        (n, r) => n + r.rowCount,
        0,
      ),
      1,
    );
    await db.withTransaction(async (tx) => {
      for (const sql of [
        "UPDATE runner_trips SET status='locked' WHERE id=$1",
        "UPDATE delivery_items SET pickup_status='picked_up',picked_up_at=now() WHERE order_id=$1",
        "UPDATE delivery_tasks SET status='picked_up',picked_up_at=now() WHERE order_id=$1",
        "UPDATE delivery_tasks SET status='delivering' WHERE order_id=$1",
        "UPDATE orders SET fulfillment_status='delivering' WHERE id=$1 AND fulfillment_status='ready'",
        "UPDATE delivery_items SET dropoff_status='delivered',delivered_at=now() WHERE order_id=$1",
        "UPDATE delivery_tasks SET status='delivered',delivered_at=now() WHERE order_id=$1",
        "UPDATE orders SET fulfillment_status='delivered' WHERE id=$1",
        "UPDATE runner_trips SET status='completed' WHERE id=$1",
      ])
        assert.equal(
          (await tx.query(sql, [id])).rowCount,
          sql.includes("delivery_items") ? stores.length : 1,
        );
    });
    assert.equal(
      (
        await db.one(
          "SELECT membership_status FROM membership_purchases WHERE order_id=$1",
          [id],
        )
      ).membership_status,
      "active",
    );
    return id;
  }
  async function settle() {
    const { week } = await db.one(
      "SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text week",
    );
    const { items } = await api(admin, "/admin/finance/generate", {
      week,
      reason,
    });
    assert.ok(items.some((s) => s.owner_id === "run_demo_001"));
    for (const sheet of items) {
      const { total } = await db.one(
        "SELECT sum(amount_fen) total FROM finance_lines JOIN settlement_entries ON id=entry_id WHERE sheet_id=$1",
        [sheet.id],
      );
      assert.equal(total, sheet.total_fen);
      assert.ok(Number(total) > 0);
      for (const status of ["approved", "settled_mock"])
        await api(admin, "/admin/finance/review", {
          sheetId: sheet.id,
          status,
          reason,
        });
    }
    return items;
  }
  return { ...ctx, pay, complete, settle };
}
module.exports = {
  fixture,
  basket,
  buyer,
  admin,
  merchant,
  runner,
  hot,
  shop,
  reason,
};
