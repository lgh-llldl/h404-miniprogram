"use strict";

const assert = require("assert");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { start } = require("../server");
const { validate } = require("../lib/schema");

const ROOT = path.resolve(__dirname, "../../..");
const envelopeSchema = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/contracts/schemas/event-envelope.schema.json"), "utf8"));

function request(port, method, urlPath, body, headers) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers: Object.assign({
        "Content-Type": "application/json",
        "X-Request-Id": "req_test_" + Math.random().toString(16).slice(2)
      }, headers || {}, payload ? { "Content-Length": Buffer.byteLength(payload) } : {})
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (err) { json = { raw: text }; }
        resolve({ status: res.statusCode, body: json, headers: res.headers });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function auth(token) {
  return { Authorization: "Bearer " + token };
}

function idem(token, key) {
  return Object.assign({ "Idempotency-Key": key }, auth(token));
}

const remark = "少辣 1号楼 312 上铺A 130-0000 0000，联系人：张三，电话：13812345678，床位A，联系人王（少辣）/分开装，联系人（张三），宿舍：3栋 502室，联系人：张三加鸡蛋，宿舍聚会请多给几双筷子";

async function quoteAndPay(port, token, items, extra) {
  const quote = await request(port, "POST", "/api/v1/checkout/quote", Object.assign({
    channel: extra && extra.channel ? extra.channel : "hot_food",
    items,
    addressId: "addr_demo_001",
    couponId: null,
    noodleQty: extra && extra.noodleQty ? extra.noodleQty : 0
  }, extra && extra.channel ? { channel: extra.channel } : {}), auth(token));
  assert.strictEqual(quote.body.code, "OK", JSON.stringify(quote.body));
  const created = await request(port, "POST", "/api/v1/orders", { quoteId: quote.body.data.quoteId, remark }, idem(token, "ord-" + quote.body.data.quoteId));
  assert.strictEqual(created.body.code, "OK", JSON.stringify(created.body));
  const pay = await request(port, "POST", "/api/v1/orders/" + created.body.data.orderId + "/pay", { payChannel: extra && extra.payChannel ? extra.payChannel : "wechat_mock" }, idem(token, "pay-" + created.body.data.orderId));
  assert.strictEqual(pay.body.code, "OK", JSON.stringify(pay.body));
  const paid = await request(port, "POST", "/api/v1/mock/payments/" + pay.body.data.paymentId + "/succeed", {}, { "X-Request-Id": "Tester-13000000000" });
  assert.strictEqual(paid.body.code, "OK", JSON.stringify(paid.body));
  return { quote: quote.body.data, orderId: created.body.data.orderId, paymentId: pay.body.data.paymentId };
}

async function checkTripRecovery(port, { customer, merchantA, merchantB, runner1, runner2, admin }) {
  const trips = "/api/v1/deliveries/trips";
  const get = (token, path = trips) => request(port, "GET", path, undefined, token && auth(token));
  const post = async (token, path, body, key = path + (body.merchantOrderId || "")) => {
    const result = await request(port, "POST", path, body, idem(token, key));
    assert.strictEqual(result.status, 200);
    return result.body.data;
  };
  assert.strictEqual((await get()).status, 401);
  for (const role of [customer, merchantA, admin]) assert.strictEqual((await get(role)).status, 403);

  async function newTask() {
    const { orderId } = await quoteAndPay(port, customer, [
      { skuId: "sku_hot_a_800", quantity: 1 }, { skuId: "sku_hot_b_800", quantity: 1 }
    ]);
    const orderPath = "/api/v1/orders/" + orderId;
    const { deliveryTaskId, orderNo, businessDate, displayOrderNo } = (await get(customer, orderPath)).body.data;
    return { orderId, orderNo, businessDate, displayOrderNo, taskId: deliveryTaskId, orderPath };
  }
  async function uploadProof(taskId) {
    const up = await post(runner1, "/api/v1/uploads/delivery-proof", {
      taskId,
      contentType: "image/png",
      dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    });
    return up.proofPhotoUrl;
  }
  async function pickupInfo(order, merchant) {
    const { items } = (await get(merchant, "/api/v1/merchant/orders")).body.data;
    const { merchantOrderId, orderNo } = items.find(row => row.orderId === order.orderId);
    return { merchantOrderId, orderNo: orderNo || order.orderNo };
  }
  async function readyStore(order, merchant) {
    const body = await pickupInfo(order, merchant);
    await post(merchant, "/api/v1/merchant/orders/" + body.merchantOrderId + "/ready", {});
    return {
      merchantOrderId: body.merchantOrderId,
      pickup: () => post(runner1, "/api/v1/deliveries/" + order.taskId + "/pickup", body)
    };
  }
  const original = await newTask();
  const { orderId, orderPath, taskId } = original;
  const path = "/api/v1/deliveries/" + taskId;
  const { tripId } = await post(runner1, path + "/claim", {});
  const { task } = (await get(runner1, orderPath)).body.data;
  assert.strictEqual(task.items.length, 2);
  async function ready(token, merchantId, merchantName) {
    const { merchantOrderId, pickup } = await readyStore(original, token);
    const { itemId } = task.items.find(item => item.merchantOrderId === merchantOrderId);
    return { store: { itemId, merchantOrderId, merchantId, merchantName }, pickup };
  }
  const first = await ready(merchantA, "mer_hot_a", "热食档口 A（测试）");
  const second = await ready(merchantB, "mer_hot_b", "热食档口 B（测试）");
  assert.strictEqual((await get(runner1)).body.data.items[0].status, "open");
  await first.pickup();
  const response = await get(runner1);
  assert.strictEqual(response.status, 200);
  assert.ok(response.body.requestId);
  assert.deepStrictEqual(response.body, {
    code: "OK", message: "成功", requestId: response.body.requestId,
    data: { items: [{
      tripId, channel: "hot_food", status: "locked", orderCount: 1, rewardFen: 150,
      tasks: [{
        businessDate: original.businessDate, displayOrderNo: original.displayOrderNo,
        taskId, orderId, orderNo: original.orderNo, status: "assigned",
        pickedStores: [{ ...first.store, pickupStatus: "picked_up" }],
        pendingStores: [{ ...second.store, pickupStatus: "pending" }]
      }]
    }] }
  });
  assert.deepStrictEqual((await get(runner1)).body.data, response.body.data);
  assert.deepStrictEqual((await get(runner2)).body.data, { items: [] });
  assert.strictEqual((await get(runner2, orderPath)).status, 403);
  assert.strictEqual((await second.pickup()).status, "picked_up");
  const proof1 = await uploadProof(taskId);
  const done = await post(runner1, path + "/complete", { proofPhotoUrl: proof1 });
  assert.strictEqual(done.status, "delivered");
  const delivered = (await get(customer, orderPath)).body.data;
  assert.strictEqual(delivered.fulfillmentStatus, "delivered");
  assert.strictEqual(delivered.deliveryProofUrl, proof1);
  assert.deepStrictEqual(delivered.merchantOrders.map(m => m.kitchenStatus), ["completed", "completed"]);
  const rows = (await get(runner1, orderPath)).body.data.task.items;
  assert.deepStrictEqual(rows.map(i => [i.pickupStatus, i.dropoffStatus, i.deliveryProofUrl]),
    [["picked_up", "delivered", proof1], ["picked_up", "delivered", proof1]]);
  const messages = (await get(customer, "/api/v1/messages")).body.data.items.filter(m => m.orderId === orderId);
  assert.deepStrictEqual(messages.map(m => [m.messageId, m.type, m.photoUrl]),
    [[done.messageId, "order_delivered", proof1]]);
  assert.deepStrictEqual((await get(runner1)).body.data, { items: [] });

  // One cancellation before the first pickup, one after locking a two-store order.
  async function refund(order) {
    const body = { reason: "行程恢复测试" };
    const { refundId } = await post(customer, order.orderPath + "/cancel", body);
    const result = await post(admin, "/api/v1/admin/refunds/" + refundId + "/approve", body);
    assert.strictEqual(result.status, "succeeded");
  }
  const a = await newTask(), b = await newTask(), extra = await newTask();
  const batch = await post(runner1, trips, { taskIds: [a.taskId, b.taskId] });
  assert.deepStrictEqual([batch.orderCount, batch.rewardFen], [2, 260]);
  await refund(a);
  const summary = async () => {
    const { items } = (await get(runner1)).body.data;
    assert.strictEqual(items.length, 1);
    const [trip] = items;
    assert.strictEqual(trip.tripId, batch.tripId);
    return [trip.status, trip.orderCount, trip.rewardFen, trip.tasks.map(task => task.orderId)];
  };
  assert.deepStrictEqual(await summary(), ["open", 1, 150, [b.orderId]]);
  const early = await request(port, "POST", "/api/v1/deliveries/" + b.taskId + "/pickup",
    await pickupInfo(b, merchantA), idem(runner1, "early"));
  assert.strictEqual(early.status, 409);
  assert.deepStrictEqual(await summary(), ["open", 1, 150, [b.orderId]]);
  await (await readyStore(b, merchantA)).pickup();
  assert.deepStrictEqual(await summary(), ["locked", 1, 150, [b.orderId]]);
  const append = await request(port, "POST", trips,
    { tripId: batch.tripId, taskIds: [extra.taskId] }, idem(runner1, "locked-append"));
  assert.strictEqual(append.status, 409);
  assert.strictEqual(append.body.code, "ORDER_STATE_CONFLICT");
  await refund(b);
  assert.deepStrictEqual(await summary(), ["exception", 1, 150, []]);

  // A rejected append leaves the task free. Refund it after a handoff on another trip.
  const last = await newTask();
  const pair = await post(runner1, trips, { taskIds: [extra.taskId, last.taskId] }, "second-trip");
  const findPair = async () => (await get(runner1)).body.data.items.find(row => row.tripId === pair.tripId);
  for (const merchant of [merchantA, merchantB]) {
    const store = await readyStore(extra, merchant);
    await store.pickup();
  }
  const picked = (await findPair()).tasks.find(row => row.taskId === extra.taskId);
  const proof2 = await uploadProof(picked.taskId);
  await post(runner1, "/api/v1/deliveries/" + picked.taskId + "/items/" + picked.pickedStores[0].itemId +
    "/complete", { proofPhotoUrl: proof2 });
  const locked = await findPair();
  assert.deepStrictEqual([locked.status, locked.orderCount, locked.rewardFen], ["locked", 2, 260]);
  assert.deepStrictEqual(locked.tasks.map(row => row.status).sort(), ["assigned", "delivered"]);
  await refund(extra);
  assert.deepStrictEqual(await findPair(), { ...locked, status: "exception" });
  assert.deepStrictEqual((await get(runner2)).body.data, { items: [] });
}

async function main() {
  const server = await start(0);
  const port = server.address().port;
  const customer = "mock-customer-usr_customer_demo";
  const merchantA = "mock-merchant-mer_hot_a";
  const merchantB = "mock-merchant-mer_hot_b";
  const runner1 = "mock-runner-run_demo_001";
  const runner2 = "mock-runner-run_demo_002";
  const admin = "mock-admin-adm_demo";

  try {
    const health = await request(port, "GET", "/api/v1/health");
    assert.strictEqual(health.body.code, "OK");
    assert.strictEqual(health.body.data.mock, true);

    const caps = await request(port, "GET", "/api/v1/meta/capabilities");
    assert.strictEqual(caps.body.data.livePayment, false);
    assert.strictEqual(caps.body.data.liveMembershipBilling, false);
    assert.strictEqual(caps.body.data.liveSettlement, false);
    assert.strictEqual(caps.body.data.autoVoiceCall, false);
    assert.strictEqual(caps.body.data.productionPublish, false);
    assert.strictEqual(caps.body.data.wechatMock, true);
    assert.strictEqual(caps.body.data.alipayMock, true);

    const products = await request(port, "GET", "/api/v1/products?channel=hot_food");
    assert.strictEqual(products.body.code, "OK");
    assert.ok(products.body.data.items.some((item) => item.skuId === "pork-trotter-rice" && item.salePriceFen === 1500));
    assert.ok(products.body.data.items.some((item) => item.skuId === "cheese-fire-noodle-box" && item.salePriceFen === 1690));
    assert.strictEqual(products.body.data.menuSource, "data/menu.js");

    const store = await request(port, "GET", "/api/v1/products?channel=convenience");
    assert.ok(store.body.data.items.some((item) => item.skuId === "shop-noodles::普通桶" && item.salePriceFen === 400));

    const lowHot = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "hot_food",
      items: [{ skuId: "sku_hot_test_1499", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(lowHot.status, 400);
    assert.strictEqual(lowHot.body.code, "MIN_SUBTOTAL_NOT_MET");
    assert.strictEqual(lowHot.body.data.shortfallFen, 1);

    const okHot = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "hot_food",
      items: [{ skuId: "sku_hot_test_1500", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(okHot.body.data.deliveryFeeFen, 100);
    assert.strictEqual(okHot.body.data.totalFen, 1600);

    const lowConv = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "convenience",
      items: [{ skuId: "sku_conv_test_749", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(lowConv.body.code, "MIN_SUBTOTAL_NOT_MET");

    const okConv = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "convenience",
      items: [{ skuId: "sku_conv_test_750", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(okConv.body.data.deliveryFeeFen, 50);
    assert.strictEqual(okConv.body.data.totalFen, 800);

    const mixed = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "hot_food",
      items: [{ skuId: "sku_hot_test_1500", quantity: 1 }, { skuId: "sku_conv_test_750", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(mixed.body.code, "CHANNEL_MISMATCH");

    const cross = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "hot_food",
      items: [{ skuId: "sku_hot_a_800", quantity: 1 }, { skuId: "sku_hot_b_800", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(cross.body.data.subtotalFen, 1600);
    assert.strictEqual(cross.body.data.deliveryFeeFen, 100);
    assert.strictEqual(cross.body.data.merchantCount, 2);
    assert.strictEqual(cross.body.data.totalFen, 1700);

    await request(port, "POST", "/api/v1/mock/membership/activate", { channel: "hot_food" }, auth(customer));
    const memberHot = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "hot_food",
      items: [{ skuId: "sku_hot_test_1499", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(memberHot.body.data.memberActive, true);
    assert.strictEqual(memberHot.body.data.deliveryFeeFen, 0);
    assert.strictEqual(memberHot.body.data.totalFen, 1499);

    const memberConvStillPlain = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "convenience",
      items: [{ skuId: "sku_conv_test_749", quantity: 1 }],
      addressId: "addr_demo_001"
    }, auth(customer));
    assert.strictEqual(memberConvStillPlain.body.code, "MIN_SUBTOTAL_NOT_MET");

    await request(port, "POST", "/api/v1/mock/reset", {});
    await request(port, "POST", "/api/v1/mock/membership/activate", { channel: "convenience" }, auth(customer));
    const noodle = await request(port, "POST", "/api/v1/checkout/quote", {
      channel: "convenience",
      items: [{ skuId: "shop-noodles::普通桶", quantity: 1 }],
      addressId: "addr_demo_001",
      noodleQty: 6
    }, auth(customer));
    assert.strictEqual(noodle.body.data.noodleFreeQty, 5);
    assert.strictEqual(noodle.body.data.noodlePaidQty, 1);
    assert.strictEqual(noodle.body.data.noodleServiceFeeFen, 100);
    assert.strictEqual(noodle.body.data.deliveryFeeFen, 0);

    await request(port, "POST", "/api/v1/mock/reset", {});

    for (const invalid of [false, null, {}, "x".repeat(501)]) {
      const response = await request(port, "POST", "/api/v1/orders", { remark: invalid },
        idem(customer, "bad-remark-" + String(invalid).length));
      assert.strictEqual(response.status, 400);
      assert.strictEqual(response.body.code, "VALIDATION_ERROR");
    }
    const paid = await quoteAndPay(port, customer, [{ skuId: "sku_hot_test_1500", quantity: 1 }]);
    const replay = await request(port, "POST", "/api/v1/mock/payments/" + paid.paymentId + "/succeed", {});
    assert.strictEqual(replay.body.data.duplicated, true);

    const merchantOrders = await request(port, "GET", "/api/v1/merchant/orders", undefined, auth(merchantA));
    assert.ok(merchantOrders.body.data.items.length >= 1);
    assert.strictEqual(merchantOrders.body.data.items[0].kitchenStatus, "accepted");

    const otherShop = await request(port, "GET", "/api/v1/orders/" + paid.orderId, undefined, auth(merchantB));
    assert.strictEqual(otherShop.status, 403);

    const available = await request(port, "GET", "/api/v1/deliveries/available?channel=hot_food", undefined, auth(runner1));
    assert.ok(available.body.data.items.length >= 1);
    const taskId = available.body.data.items[0].taskId;
    assert.ok(!JSON.stringify(available.body.data.items[0]).includes("312"));
    assert.ok(!available.body.data.items[0].roomNo);
    const opened = await request(port, "GET", "/api/v1/events/outbox", undefined, auth(runner1));
    assert.ok(opened.body.data.items.some(event => event.data.taskId === taskId));
    const detail = token => request(port, "GET", "/api/v1/orders/" + paid.orderId, undefined, auth(token));
    for (const token of [admin, customer])
      assert.strictEqual((await detail(token)).body.data.items[0].remark, remark);
    assert.deepStrictEqual((await detail(admin)).body.data.address, {
      buildingId: "building_demo_001", buildingHint: "1号楼", roomNo: "312", bedLabel: "上铺A"
    });
    const mine = await detail(merchantA);
    for (const view of [mine.body.data, merchantOrders.body.data.items[0]])
      assert.strictEqual(view.items[0].remark, "少辣 *** *** *** ***，联系人：***，电话：***，床位***，联系人***（少辣）/分开装，联系人（***），宿舍：***，联系人：***加鸡蛋，宿舍聚会请多给几双筷子");
    for (const token of [merchantA, runner1]) {
      const poll = await request(port, "GET", "/api/v1/events/outbox", undefined, auth(token));
      const events = poll.body.data.items;
      assert.ok(events.length);
      assert.doesNotMatch(JSON.stringify(events), /remark|少辣|张三|13812345678|Tester|13000000000|1号楼|上铺A|130-0000/);
      const stream = await fetch("http://127.0.0.1:" + port + "/api/v1/events/stream", {
        headers: auth(token), signal: AbortSignal.timeout(4000)
      });
      const reader = stream.body.getReader();
      let frames = "";
      try {
        while (!frames.includes(events.at(-1).eventId)) {
          const chunk = await reader.read();
          assert.ok(!chunk.done);
          frames += Buffer.from(chunk.value).toString();
        }
        assert.doesNotMatch(frames, /remark|少辣|张三|13812345678|Tester|13000000000|1号楼|上铺A|130-0000/);
      } finally {
        await reader.cancel();
      }
    }
    for (const response of [mine, merchantOrders, available, opened]) {
      assert.doesNotMatch(JSON.stringify(response.body.data), /buildingHint|1号楼|roomNo|bedLabel|contactName|contactPhone|address/i);
    }

    const [claimA, claimB] = await Promise.all([
      request(port, "POST", "/api/v1/deliveries/" + taskId + "/claim", {}, idem(runner1, "claim-a-" + taskId)),
      request(port, "POST", "/api/v1/deliveries/" + taskId + "/claim", {}, idem(runner2, "claim-b-" + taskId))
    ]);
    const statuses = [claimA.status, claimB.status].sort();
    assert.deepStrictEqual(statuses, [200, 409]);
    const loser = claimA.status === 409 ? claimA : claimB;
    assert.strictEqual(loser.body.code, "DELIVERY_ALREADY_CLAIMED");

    await request(port, "POST", "/api/v1/mock/reset", {});
    await checkTripRecovery(port, { customer, merchantA, merchantB, runner1, runner2, admin });
    await request(port, "POST", "/api/v1/mock/reset", {});
    const tripOrders = [];
    for (let i = 0; i < 3; i += 1) {
      tripOrders.push(await quoteAndPay(port, customer, [{ skuId: "sku_hot_test_1500", quantity: 1 }], { payChannel: i % 2 ? "alipay_mock" : "wechat_mock" }));
    }
    const openTasks = await request(port, "GET", "/api/v1/deliveries/available?channel=hot_food", undefined, auth(runner1));
    const threeIds = openTasks.body.data.items.slice(0, 3).map((item) => item.taskId);
    const trip = await request(port, "POST", "/api/v1/deliveries/trips", { taskIds: threeIds }, idem(runner1, "trip-3"));
    assert.strictEqual(trip.body.code, "OK", JSON.stringify(trip.body));
    assert.strictEqual(trip.body.data.orderCount, 3);
    assert.strictEqual(trip.body.data.rewardFen, 330);
    const list = await request(port, "GET", "/api/v1/deliveries/trips", undefined, auth(runner1));
    assert.deepStrictEqual(list.body.data.items[0].tasks.map(task => task.taskId), threeIds);

    const extraHot = await quoteAndPay(port, customer, [{ skuId: "sku_hot_test_1500", quantity: 1 }]);
    const convPaid = await quoteAndPay(port, customer, [{ skuId: "sku_conv_test_750", quantity: 1 }], { channel: "convenience" });
    const hotLeft = await request(port, "GET", "/api/v1/deliveries/available?channel=hot_food", undefined, auth(runner2));
    const convTasks = await request(port, "GET", "/api/v1/deliveries/available?channel=convenience", undefined, auth(runner2));
    assert.ok(hotLeft.body.data.items.length >= 1, extraHot.orderId);
    const mixedTrip = await request(port, "POST", "/api/v1/deliveries/trips", {
      taskIds: [hotLeft.body.data.items[0].taskId, convTasks.body.data.items[0].taskId]
    }, idem(runner2, "trip-mixed"));
    assert.strictEqual(mixedTrip.body.code, "DELIVERY_CHANNEL_MISMATCH");

    const events = await request(port, "GET", "/api/v1/events/outbox?pageSize=50", undefined, auth(admin));
    assert.ok(events.body.data.items.length >= 3);
    events.body.data.items.forEach((event) => {
      const errors = validate(envelopeSchema, event);
      assert.deepStrictEqual(errors, [], JSON.stringify({ event, errors }));
      assert.ok(!JSON.stringify(event.data).includes("deliveryCode"));
    });
    assert.ok(events.body.data.items.some((event) => event.eventType === "payment.succeeded"));
    assert.ok(events.body.data.items.some((event) => event.eventType === "merchant.accepted"));
    assert.ok(events.body.data.items.some((event) => event.eventType === "print.requested"));
    assert.ok(events.body.data.items.some((event) => event.eventType === "delivery.claimed"));

    const live = await request(port, "PATCH", "/api/v1/admin/config/livePayment", { value: true, reason: "should fail" }, idem(admin, "cfg-live"));
    assert.strictEqual(live.status, 403);

    const customerOrder = await request(port, "GET", "/api/v1/orders/" + convPaid.orderId, undefined, auth(customer));
    assert.ok(customerOrder.body.data.orderNo);
    assert.strictEqual(customerOrder.body.data.deliveryCode, undefined);

    console.log("contract tests ok");
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
