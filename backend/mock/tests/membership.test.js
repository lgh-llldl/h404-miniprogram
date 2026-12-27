"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { start } = require("../server");
const { signature } = require("../lib/commerce");
const { validate } = require("../lib/schema");
const envelope = require("../../../docs/contracts/schemas/event-envelope.schema.json");

const admin = "mock-admin-adm_demo";
const customer = "mock-customer-usr_customer_demo";
const store = "mock-merchant-mer_conv";
const hot = {
  channel: "hot_food", preview: true, addressId: "addr_demo_001",
  items: ["sku_hot_a_800", "sku_hot_b_800"].map(skuId => ({ skuId, quantity: 1 }))
};
const cups = (quantity, noodleQty = quantity) => ({
  channel: "convenience", preview: true, addressId: "addr_demo_001", noodleQty,
  items: [{ skuId: "shop-noodles::普通桶", quantity }]
});

async function main() {
  const server = await start(0);
  const base = "http://127.0.0.1:" + server.address().port + "/api/v1";
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  async function api(path, body, role = customer, expected = "OK", key = crypto.randomUUID()) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { Authorization: "Bearer " + role, "Idempotency-Key": key, "Content-Type": "application/json" }
    });
    const json = await response.json();
    assert.equal(json.code, expected, path + " " + JSON.stringify(json));
    assert.equal(response.ok, expected === "OK");
    return json.data;
  }
  const reset = () => api("/mock/reset", {});
  const me = async () => (await api("/membership/me")).items;
  const left = async () => (await me())[1].remainingFreeNoodleUses;
  const quote = (input, err) => api("/checkout/quote", input, customer, err);
  const buy = (channel, err) => api("/membership/purchases", { channel, agreed: true, priceFen: 1 }, customer, err);
  const create = (q, err) => api("/orders", { quoteId: q.quoteId, agreed: true, totalFen: 1 }, customer, err);
  const pay = (o, channel = "wechat_mock") => api((o.orderId ? "/orders/" + o.orderId :
    "/membership/purchases/" + o.purchaseId) + "/pay", { payChannel: channel });
  const simulate = (p, result = "succeed") => api("/mock/payments/" + p.paymentId + "/" + result, {});
  const events = async role => (await api("/events/outbox?pageSize=50", null, role || admin)).items;
  const history = async () => (await api("/admin/membership/purchases", null, admin)).items;
  const approve = (r, error) => api("/admin/refunds/" + r.refundId + "/approve", { reason: "隔离环境核对" }, admin, error);
  const cancel = order => api("/orders/" + order.orderId + "/cancel", {});
  const refund = id => api("/membership/purchases/" + id + "/refund", {});
  const sign = body => ({ ...body, signature: signature(body) });
  try {
    await reset();
    await api("/membership/purchases", { channel: "hot_food" }, customer, "AGREEMENT_REQUIRED");
    for (const action of ["fail", "cancel"]) {
      const p = await pay(await buy("hot_food"));
      await simulate(p, "pending");
      assert.equal((await me())[0].active, false);
      await simulate(p, action);
      assert.equal((await me())[0].active, false);
      assert.equal((await simulate(p)).status, "refund_pending");
      await simulate(p);
    }
    assert.equal((await events()).filter(e => e.eventType === "refund.updated").length, 2);
    assert.equal((await events()).filter(e => e.eventType === "membership.activated").length, 0);
    const stale = await quote(hot);
    const hotPurchase = await buy("hot_food");
    await buy("hot_food", "PAYMENT_PENDING");
    const hotPay = await pay(hotPurchase);
    assert.equal(hotPay.amountFen, 399);
    const receipt = {
      mock: true, channel: "wechat_mock", paymentId: hotPay.paymentId, membershipPurchaseId: hotPurchase.purchaseId,
      channelTradeNo: "test-trade", currency: "CNY", result: "succeeded", timestamp: clock, amountFen: 399
    };
    const webhook = (r, code) => api("/webhooks/wechatpay", r, customer, code);
    await webhook(receipt, "INVALID_SIGNATURE");
    await webhook(sign({ ...receipt, timestamp: 0 }), "INVALID_SIGNATURE");
    await webhook(sign({ ...receipt, amountFen: 1 }), "PAYMENT_AMOUNT_MISMATCH");
    await webhook(sign({ ...receipt, orderId: "wrong" }), "ORDER_STATE_CONFLICT");
    await api("/webhooks/alipay", sign(receipt), customer, "ORDER_STATE_CONFLICT");
    assert.equal((await me())[0].active, false);
    await webhook(sign(receipt));
    assert.ok((await webhook(sign(receipt))).duplicated);
    const otherTrade = sign({ ...receipt, channelTradeNo: "second" });
    assert.equal((await webhook(otherTrade)).status, "refund_pending");
    assert.ok((await webhook(otherTrade)).duplicated);
    await create(stale, "QUOTE_CHANGED");
    await buy("hot_food", "MEMBER_ALREADY_ACTIVE");
    const small = await quote(cups(1));
    assert.equal(small.eligible, false);
    await create(small, "MIN_SUBTOTAL_NOT_MET");
    await simulate(await pay(await buy("convenience"), "alipay_mock"));
    assert.ok((await me()).every(m => m.active && m.remainingDays === 30));
    assert.equal((await api("/merchant/orders", null, store)).items.length, 0);
    assert.equal((await events()).filter(e => e.eventType.startsWith("delivery.") || e.eventType.startsWith("print.")).length, 0);
    assert.deepEqual((await history()).slice(0, 2).map(p => p.passId), ["dorm_store_pass", "hot_food_pass"]);
    const unused = await refund(hotPurchase.purchaseId);
    assert.equal(unused.status, "refund_pending");
    await approve(unused);
    assert.equal((await me())[0].active, false);
    assert.equal(await left(), 5);
    console.log("PASS independent passes, consent, channels, late and forged receipts, price recheck, unused refund");

    await reset();
    const normal = await quote({ ...hot, couponId: "c2" });
    assert.equal(normal.eligible, true);
    assert.equal(normal.totalFen, 1500);
    const q = await quote({ ...hot, buyPass: true });
    assert.deepEqual([q.normalTotalFen, q.memberTotalFen, q.passFen, q.totalFen], [1700, 1600, 399, 1999]);
    await api("/orders", { quoteId: q.quoteId }, customer, "AGREEMENT_REQUIRED");
    const race = await Promise.allSettled([create(q), buy("hot_food")]);
    assert.equal(race.filter(x => x.status === "fulfilled").length, 1);
    assert.match(race.find(x => x.status === "rejected").reason.message, /PAYMENT_PENDING/);
    const target = race.find(x => x.status === "fulfilled").value;
    if (!target.orderId) await api("/membership/purchases/" + target.purchaseId + "/cancel", {});
    const order = target.orderId ? target : await create(q);
    await create(q, "ORDER_STATE_CONFLICT");
    const [a, b] = await Promise.all([pay(order), pay(order)]);
    assert.equal(a.paymentId, b.paymentId);
    assert.equal(a.amountFen, 1999);
    const callbacks = await Promise.all([simulate(a), simulate(b)]);
    assert.equal(callbacks.filter(p => p.duplicated).length, 1);
    const outbox = await events();
    for (const e of outbox) {
      assert.deepEqual(validate(envelope, e), []);
      if (["payment.succeeded", "membership.activated", "entitlement.updated"].includes(e.eventType)) {
        assert.deepEqual(validate(require("../../../docs/contracts/schemas/" + e.eventType + ".schema.json"), e.data), []);
      }
    }
    for (const type of ["payment.succeeded", "membership.activated", "delivery.task_opened"]) {
      assert.equal(outbox.filter(e => e.eventType === type).length, 1);
    }
    assert.equal(outbox.filter(e => e.eventType === "print.requested").length, 2);
    for (const suffix of ["a", "b"]) {
      const merchant = "mock-merchant-mer_hot_" + suffix;
      const view = await api("/orders/" + order.orderId, null, merchant);
      assert.equal(view.items.length, 1);
      assert.equal(view.items[0].skuId, "sku_hot_" + suffix + "_800");
      assert.equal(view.membershipPurchaseId, undefined);
      assert.ok((await events(merchant)).every(e => e.merchantId === "mer_hot_" + suffix));
    }
    await api("/admin/membership/purchases", null, store, "FORBIDDEN");
    await api("/orders/" + order.orderId, null, "mock-runner-run_demo_001", "FORBIDDEN");
    console.log("PASS combined race, cross-store single payment and delivery, role isolation, event schemas");

    await reset();
    await quote(cups(1, 2), "VALIDATION_ERROR");
    const combo = await quote({ ...cups(2, 1), buyPass: true });
    assert.deepEqual([combo.normalTotalFen, combo.memberTotalFen, combo.totalFen], [950, 800, 1199]);
    const food = await create(combo);
    const payment = await pay(food, "alipay_mock");
    assert.equal((await me())[1].active, false);
    await simulate(payment);
    await simulate(payment);
    assert.equal(await left(), 4);
    const four = await create(await quote(cups(4)));
    assert.equal(await left(), 0);
    const sixth = await quote(cups(1));
    assert.equal(sixth.noodleServiceFeeFen, 100);
    await cancel(four);
    assert.equal(await left(), 4);
    await create(sixth, "ENTITLEMENT_CHANGED");
    const q1 = await quote(cups(4)), q2 = await quote(cups(4));
    const parallel = await Promise.allSettled([create(q1), create(q2)]);
    assert.equal(parallel.filter(result => result.status === "fulfilled").length, 1);
    assert.match(parallel.find(x => x.status === "rejected").reason.message, /ENTITLEMENT_CHANGED/);
    assert.equal(await left(), 0);
    const reserved = parallel.find(x => x.status === "fulfilled").value;
    await simulate(await pay(reserved), "cancel");
    assert.equal(await left(), 4);
    const rf = await cancel(food);
    assert.equal(rf.amountFen, 800);
    assert.equal((await cancel(food)).refundId, rf.refundId);
    await approve(rf);
    await approve(rf);
    assert.equal(await left(), 5);
    assert.equal((await history())[0].refundStatus, "partially_refunded");
    const used = await refund(food.membershipPurchaseId);
    assert.equal(used.status, "pending_review");
    assert.equal(used.amountFen, 399);
    assert.equal((await refund(food.membershipPurchaseId)).refundId, used.refundId);
    await api("/admin/refunds/" + used.refundId + "/approve", {}, admin, "VALIDATION_ERROR");
    await approve(used);
    assert.equal((await history())[0].refundedFen, 1199);
    assert.equal((await history())[0].refundStatus, "refunded");
    assert.equal((await me())[1].active, false);
    await simulate(payment);
    assert.equal((await me())[1].active, false);
    console.log("PASS atomic reservation, sixth charged, release, refund caps, manual review and replay");

    await reset();
    const broken = await create(await quote({ ...cups(2, 1), buyPass: true }));
    const verified = await pay(broken);
    const randomInt = crypto.randomInt;
    try {
      // Inject a delivery-code failure after activation, before merchant release.
      crypto.randomInt = () => { throw new Error("test delivery-code fault"); };
      assert.equal((await simulate(verified)).status, "refund_pending");
    } finally { crypto.randomInt = randomInt; }
    assert.equal((await me())[1].active, false);
    assert.equal((await api("/orders/" + broken.orderId)).paymentStatus, "closed");
    assert.ok((await simulate(verified)).duplicated);
    const failedEvents = await events();
    assert.deepEqual(failedEvents.map(e => e.eventType), ["refund.updated", "payment.exception"]);
    assert.equal(failedEvents[0].data.amountFen, 1199);
    console.log("PASS rollback after verified receipt, outbox isolation, single compensation");

    await reset();
    const paid = await create(await quote({ ...cups(5), buyPass: true }));
    await simulate(await pay(paid));
    const row = (await api("/merchant/orders", null, store)).items[0];
    assert.equal(row.items[0].noodleServiceQty, 5);
    await api("/merchant/orders/" + row.merchantOrderId + "/ready", {}, store);
    await approve(await cancel(paid));
    assert.equal(await left(), 0);
    const record = (await history())[0];
    assert.ok(record.usage.some(e => e.action === "consume" && e.quantity === 5));
    assert.equal(Date.parse(record.expiresAt) - Date.parse(record.paidAt), 2592000000);
    const expiredQuote = await quote(cups(1));
    clock += 300000;
    await create(expiredQuote, "QUOTE_EXPIRED");
    clock += 2592000000 - 300000 - 1;
    assert.equal((await me())[1].active, true);
    const last = await quote(cups(1));
    clock++;
    assert.equal((await me())[1].active, false);
    await create(last, "QUOTE_CHANGED");
    assert.equal((await quote(cups(1))).totalFen, 550);
    await simulate(await pay(await buy("convenience")));
    assert.equal(await left(), 5);
    const timeout = await create(await quote(cups(2)));
    const late = await pay(timeout);
    assert.equal(await left(), 3);
    clock += 300001;
    assert.equal(await left(), 5);
    assert.equal((await simulate(late)).status, "refund_pending");
    clock += 2592000000;
    assert.equal(await left(), 0);
    console.log("PASS consumed services never restored, precise expiry, new cycle, timeout compensation");
    console.log("membership tests ok");
  } finally {
    Date.now = now;
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
