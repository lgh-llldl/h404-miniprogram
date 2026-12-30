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
const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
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
  const ctx = context ?? (await setup(t));
  const { api, db } = ctx;
  await api(
    merchant,
    "/merchant/settings/accept-mode",
    { merchantId: "mer_hot_a", acceptMode: "manual" },
    200,
    "PATCH",
  );
  const codes = new Map();
  async function pay(quoteId) {
    const { orderId, deliveryCode } = await api(buyer, "/orders", {
      quoteId,
      agreed: true,
      totalFen: 1,
    });
    codes.set(orderId, deliveryCode);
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
    const path = "/deliveries/" + task.id;
    const claimed = cross
      ? await api(runner, "/deliveries/trips", { taskIds: [task.id] })
      : await api(runner, path + "/claim", {});
    assert.equal(claimed.orderCount, 1);
    const detail = await api(runner, path);
    assert.ok(detail.address);
    assert.equal(detail.items.length, stores.length);
    const { order_no: orderNo } = await db.one("SELECT order_no FROM orders WHERE id=$1", [id]);
    for (const [i, m] of stores.entries()) {
      const pickup = await api(runner, path + "/pickup", {
        merchantOrderId: m.id,
        orderNo,
      });
      assert.equal(
        pickup.status,
        i + 1 === stores.length ? "picked_up" : "assigned",
      );
    }
    await api(runner, path + "/depart", {});
    const uploaded = await api(runner, "/uploads/delivery-proof", {
      taskId: task.id,
      contentType: "image/png",
      dataBase64: TINY_PNG_B64,
    });
    const finish = path + "/items/" + detail.items[0].itemId + "/complete";
    const body = { proofPhotoUrl: uploaded.proofPhotoUrl };
    assert.equal((await api(runner, finish, body)).status, "delivered");
    await api(runner, finish, body, 409);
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
  return { ...ctx, codes, pay, complete, settle };
}
module.exports = {
  TINY_PNG_B64,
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
