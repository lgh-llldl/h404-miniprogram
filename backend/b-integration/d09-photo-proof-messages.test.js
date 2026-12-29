"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { start } = require("../mock/server");
const { createTestSchema } = require("../db/checks/isolated_schema");
const { createOrderPersistence } = require("../db/pg_orders");
const { createConsumer } = require("../b-notify");
const { createDelivery } = require("../b-notify/c04");
const { render } = require("../b-notify/printer");
const orderApi = require("../../utils/orderApi");
const messageApi = require("../../utils/messageApi");

const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const TINY_PNG_BUF = Buffer.from(TINY_PNG_B64, "base64");

async function httpJson(origin, method, urlPath, token, body, idem) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idem) headers["Idempotency-Key"] = idem;
  const res = await fetch(origin + "/api/v1" + urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  return { status: res.status, body: await res.json() };
}

test("D09 customer miniprogram modules & app.json registration", () => {
  const appJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../app.json"), "utf8"));
  assert.ok(appJson.pages.includes("pages/messages/messages"));
  assert.equal(appJson.tabBar.list.length, 5);

  const mapped = orderApi.toPageOrder({
    orderId: "ord_1",
    orderNo: "H20261227001",
    channel: "hot_food",
    paymentStatus: "paid",
    fulfillmentStatus: "delivered",
    deliveryStatus: "delivered",
    subtotalFen: 1500,
    deliveryFeeFen: 100,
    noodleServiceFeeFen: 0,
    discountFen: 0,
    totalFen: 1600,
    deliveryProofUrl: "/api/v1/delivery-proofs/proof_1234567890abcdef",
    deliveryProofUploadedAt: "2026-12-27T12:00:00.000Z",
    items: [],
  });
  assert.equal(mapped.orderNo, "H20261227001");
  assert.equal(mapped.cred, undefined);
  assert.equal(mapped.deliveryCode, undefined);
  assert.equal(mapped.deliveryProofUrl, "/api/v1/delivery-proofs/proof_1234567890abcdef");
  assert.match(mapped.resolvedProofUrl, /\/api\/v1\/delivery-proofs\/proof_1234567890abcdef$/);

  const msg = messageApi.mapMessage({
    messageId: "msg_1",
    orderId: "ord_1",
    orderNo: "H20261227001",
    type: "order_delivered",
    title: "跑腿配送通知",
    content: "订单已送达（订单号 H20261227001）",
    photoUrl: "/api/v1/delivery-proofs/proof_1234567890abcdef",
    createdAt: "2026-12-27T12:00:00.000Z",
    readAt: null,
  });
  assert.equal(msg.isUnread, true);
  assert.match(msg.resolvedPhotoUrl, /\/api\/v1\/delivery-proofs\/proof_1234567890abcdef$/);
});

async function runFulfillmentFlow(t, mode) {
  let origin, workerDb;
  if (mode === "postgres") {
    assert.ok(process.env.H404_PG_TEST_DATABASE_URL, "H404_PG_TEST_DATABASE_URL required");
    const { setup } = require("../db/tests/workbench_server");
    const s = await setup(t);
    workerDb = s.db;
    origin = s.url().replace(/\/api\/v1$/, "");
  } else {
    // The in-memory Mock path must not inherit an ambient H404_DB_MODE=postgres.
    const savedMode = process.env.H404_DB_MODE;
    delete process.env.H404_DB_MODE;
    let server;
    try {
      server = await start(0, {});
    } finally {
      if (savedMode === undefined) delete process.env.H404_DB_MODE;
      else process.env.H404_DB_MODE = savedMode;
    }
    t.after(async () => {
      await new Promise((r) => server.close(r));
    });
    origin = "http://127.0.0.1:" + server.address().port;
  }

  // Login tokens
  let tokCustomer = "mock-customer-usr_customer_demo";
  let tokMerchantA = "mock-merchant-mer_hot_a";
  let tokRunner = "mock-runner-run_demo_001";
  let tokAdmin = "mock-admin-adm_demo";
  if (mode === "postgres") {
    const login = async (role, actorId) => {
      const r = await httpJson(origin, "POST", "/auth/workbench", null, { role, actorId });
      assert.equal(r.status, 200);
      return r.body.data.token;
    };
    tokCustomer = "mock-customer-usr_customer_demo";
    tokMerchantA = "mock-merchant-mer_hot_a";
    tokRunner = await login("runner", "run_demo_001");
    tokAdmin = await login("admin", "adm_demo");
  }

  // 1. Place & pay single-store hot_food order
  const items = [{ skuId: "sku_hot_a_800", quantity: 2 }];
  const q = await httpJson(origin, "POST", "/checkout/quote", tokCustomer, { channel: "hot_food", addressId: "addr_demo_001", items });
  assert.equal(q.status, 200);
  const created = await httpJson(origin, "POST", "/orders", tokCustomer, {
    channel: "hot_food",
    addressId: "addr_demo_001",
    items,
    quoteId: q.body.data.quoteId,
  }, "d09-ord-" + mode);
  assert.equal(created.status, 200);
  const orderId = created.body.data.orderId;
  const paid = await httpJson(origin, "POST", "/orders/" + orderId + "/pay", tokCustomer, { payChannel: "wechat_mock", mock: true }, "d09-pay-" + mode);
  assert.equal(paid.status, 200);
  const sim = await httpJson(origin, "POST", "/mock/payments/" + paid.body.data.paymentId + "/succeed", tokCustomer, {}, "d09-sim-" + mode);
  assert.equal(sim.status, 200);

  const orderDetail = await httpJson(origin, "GET", "/orders/" + orderId, tokCustomer);
  assert.equal(orderDetail.status, 200);
  const orderNo = orderDetail.body.data.orderNo;
  assert.ok(orderNo);
  assert.equal(orderDetail.body.data.deliveryCode, undefined);

  // 2. Verify b-notify WeCom (Merchant = orderNo only, zero PII; Runner = orderNo + building + room + bed) & Printer
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h404-d09-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hAdmin = {};
  const hMerch = {};
  const hRunner = {};
  const hCust = {};
  const directory = {
    sessions: new Map([
      [hAdmin, { id: "adm_1", role: "admin", active: true, audit: true }],
      [hMerch, { id: "staff_a", role: "merchant", merchantId: "mer_hot_a", active: true, onDuty: true }],
      [hRunner, { id: "run_demo_001", role: "runner", active: true, onDuty: true, campusId: "campus_demo", channels: ["hot_food", "convenience"], canDeliver: true, load: 0 }],
      [hCust, { id: "usr_customer_demo", role: "customer", active: true }],
    ]),
    customers: new Map([[orderId, "usr_customer_demo"]]),
    grants: new Map(),
  };
  if (workerDb) {
    const create = () => require("../b-notify/worker").createWorker({
      db:workerDb, directory, file:path.join(dir,"service.json")
    });
    const first = await create().sync();
    assert.ok(first.acked > 0);
    assert.equal(first.retry,0);
    assert.equal((await create().sync()).acked,0);
    const batch = require("../b-notify/worker").runBatch;
    const opts = {db:workerDb,directory,file:path.join(dir,"service.json"),auditHandle:hAdmin,
      retryPolicy:{maxAttempts:2,baseDelayMs:100,factor:2,maxDelayMs:1000}};
    await assert.rejects(batch({...opts,auditHandle:hMerch}),/FORBIDDEN/);
    const recovered=await batch(opts);
    assert.ok(recovered.queued.messages.created>0);
    assert.equal((await batch(opts)).queued.messages.created,0);
    fs.writeFileSync(opts.file+".lock","",{flag:"wx"});
    await assert.rejects(batch(opts),{code:"EEXIST"});
    // Only our own test marker, created after both batches completed.
    // Production operators must independently confirm no writer is alive.
    fs.unlinkSync(opts.file+".lock");
    const resumed=await batch(opts);
    assert.equal(resumed.leased.acked,0);
    assert.equal(resumed.queued.messages.created,0);
    assert.equal(fs.existsSync(opts.file+".lock"),false);
    console.log("E05 stale marker refused; verified idle test marker removed; no replay");
  }
  const consumer = createConsumer({
    file: path.join(dir, "journal.json"),
    directory,
    mode: mode === "postgres" ? "lease" : "mock",
    actorId: "adm_demo",
    origin,
    token: tokAdmin,
    // Lease mode only attaches the simulated printer when a print simulator is supplied.
    simulatePrint() {
      return "printed";
    },
  });
  await consumer.sync();
  const delivery = createDelivery({
    file: path.join(dir, "c04.json"),
    directory,
    retryPolicy: { maxAttempts: 2, baseDelayMs: 100, factor: 2, maxDelayMs: 1000 },
  });
  delivery.ingestFromConsumer(consumer, hAdmin);
  await delivery.drain();
  const jobs = delivery.snapshot().jobs.filter((j) => j.orderId === orderId);
  const merchantWecom = jobs.filter((j) => j.adapter === "wecom" && j.recipientRef.startsWith("merchant:"));
  const runnerWecom = jobs.filter((j) => j.adapter === "wecom" && j.recipientRef.startsWith("runner:"));
  assert.ok(merchantWecom.length >= 1, "merchant WeCom notification must be dispatched");
  // The random order number itself can contain "312". Check the room separately.
  for (const j of merchantWecom) {
    assert.ok(j.summary.includes(orderNo), "merchant WeCom must contain orderNo");
    assert.doesNotMatch(j.summary.replace(orderNo, " "), /312|号楼|号寝|号床|上铺|床位|寝室|contactPhone|138\d{8}/);
  }
  assert.ok(runnerWecom.length >= 1, "runner WeCom notification must be dispatched");
  for (const j of runnerWecom) {
    assert.ok(j.summary.includes(orderNo), "runner WeCom must contain orderNo");
    assert.match(j.summary.replace(orderNo, " "), /312/);
    assert.doesNotMatch(j.summary, /contactPhone|138\d{8}|deliveryCode|pickupCode/);
  }
  const printJobs = consumer.printStatus(hMerch);
  assert.equal(printJobs.length, 1);
  const ticketText = await consumer.preview(hMerch, printJobs[0].jobId);
  const { displayOrderNo, businessDate } = orderDetail.body.data;
  assert.match(displayOrderNo, /^[5-9][0-9]{2}$/);
  assert.ok(ticketText.split("\n").includes("订单号  " + displayOrderNo));
  assert.ok(ticketText.split("\n").includes("营业日  " + businessDate));
  assert.ok(!ticketText.includes(orderNo), "ticket must not mix the internal and daily numbers");
  assert.match(ticketText, /送达    .*312/);
  assert.doesNotMatch(ticketText, /取餐码/);

  // 3. Merchant marks ready & Runner claims task
  const mOrders = await httpJson(origin, "GET", "/merchant/orders", tokMerchantA);
  assert.equal(mOrders.status, 200);
  const mo = mOrders.body.data.items.find((x) => x.orderId === orderId);
  assert.equal(mo.orderNo, orderNo);
  const ready = await httpJson(origin, "POST", "/merchant/orders/" + mo.merchantOrderId + "/ready", tokMerchantA, {}, "d09-ready");
  assert.equal(ready.status, 200);

  const avail = await httpJson(origin, "GET", "/deliveries/available?channel=hot_food", tokRunner);
  const task = avail.body.data.items.find((x) => x.orderId === orderId);
  assert.ok(task);
  assert.equal(task.orderNo, orderNo);
  const claimed = await httpJson(origin, "POST", "/deliveries/" + task.taskId + "/claim", tokRunner, {}, "d09-claim");
  assert.equal(claimed.status, 200);

  // 4. Pickup by orderNo (reject wrong orderNo, accept right orderNo)
  const wrongPickup = await httpJson(origin, "POST", "/deliveries/" + task.taskId + "/pickup", tokRunner, {
    merchantOrderId: mo.merchantOrderId,
    orderNo: "WRONG_ORDER_NO",
  }, "d09-pick-wrong");
  assert.equal(wrongPickup.status, 400);

  const goodPickup = await httpJson(origin, "POST", "/deliveries/" + task.taskId + "/pickup", tokRunner, {
    merchantOrderId: mo.merchantOrderId,
    orderNo,
  }, "d09-pick-ok");
  assert.equal(goodPickup.status, 200);
  assert.equal(goodPickup.body.data.status, "picked_up");

  const rDetail = await httpJson(origin, "GET", "/orders/" + orderId, tokRunner);
  const itemId = (rDetail.body.data.task ? rDetail.body.data.task.items : rDetail.body.data.items)[0].itemId;

  // 5. Complete requires valid proof photo (reject missing & forged)
  const noPhoto = await httpJson(origin, "POST", "/deliveries/" + task.taskId + "/items/" + itemId + "/complete", tokRunner, {}, "d09-nophoto");
  assert.equal(noPhoto.status, 400);
  assert.equal(noPhoto.body.code, "DELIVERY_PROOF_REQUIRED");

  const forgedPhoto = await httpJson(origin, "POST", "/deliveries/" + task.taskId + "/items/" + itemId + "/complete", tokRunner, {
    proofPhotoUrl: "/api/v1/delivery-proofs/proof_nonexistent1234",
  }, "d09-forged");
  assert.equal(forgedPhoto.status, 400);
  assert.equal(forgedPhoto.body.code, "DELIVERY_PROOF_REQUIRED");

  // Upload real PNG proof photo & verify GET serves exact bytes
  const uploaded = await httpJson(origin, "POST", "/uploads/delivery-proof", tokRunner, {
    taskId: task.taskId,
    contentType: "image/png",
    dataBase64: TINY_PNG_B64,
  });
  assert.equal(uploaded.status, 200);
  const proofPhotoUrl = uploaded.body.data.proofPhotoUrl;
  assert.match(proofPhotoUrl, /^\/api\/v1\/delivery-proofs\/proof_[a-zA-Z0-9_-]+$/);

  const repeated = await httpJson(origin,"POST","/uploads/delivery-proof",tokRunner,{
    taskId:task.taskId, contentType:"image/png", dataBase64:TINY_PNG_B64
  });
  assert.equal(repeated.body.data.proofPhotoUrl,proofPhotoUrl);
  const read = token => fetch(origin + proofPhotoUrl, { redirect: "error", headers: token ? { Authorization: "Bearer " + token } : {} });
  assert.equal((await read()).status,401);
  assert.equal((await read(tokMerchantA)).status,404);
  assert.equal((await read(tokCustomer)).status,404);
  const bad = await httpJson(origin,"POST","/uploads/delivery-proof",tokRunner,{taskId:task.taskId,contentType:"image/png",dataBase64:"ZmFrZQ=="});
  assert.equal(bad.status,400);
  const link = await httpJson(origin,"POST","/deliveries/"+task.taskId+"/items/"+itemId+"/complete",tokRunner,{proofPhotoUrl:"https://example.invalid/a.jpg"},"e02-link");
  assert.equal(link.status,400);
  const imgRes = await read(tokRunner);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("content-type"), "image/png");
  const imgBuf = Buffer.from(await imgRes.arrayBuffer());
  assert.deepEqual(imgBuf.subarray(0,8), TINY_PNG_BUF.subarray(0,8));

  // Path traversal attempt must fail with 404
  const badImg = await fetch(origin + "/api/v1/delivery-proofs/..%2F..%2Fetc%2Fpasswd", { redirect: "error" });
  assert.equal(badImg.status, 404);

  if (workerDb) {
    const basket = {channel:"hot_food",addressId:"addr_demo_001",items};
    const quote = await httpJson(origin,"POST","/checkout/quote",tokCustomer,basket);
    const other = await httpJson(origin,"POST","/orders",tokCustomer,
      {...basket,quoteId:quote.body.data.quoteId},"e02-other");
    assert.equal(other.status,200);
    assert.notEqual(other.body.data.orderId,orderId);
    // Valid image bytes attached to another order must not complete this task.
    await workerDb.query(`INSERT INTO delivery_proofs(id,task_id,order_id,runner_id,content_type,byte_size,data_base64)
      SELECT 'proof_other_order',task_id,$1,runner_id,content_type,byte_size,data_base64
      FROM delivery_proofs WHERE id=$2`,[other.body.data.orderId,uploaded.body.data.photoId]);
    const wrong = await httpJson(origin,"POST","/deliveries/"+task.taskId+"/items/"+itemId+"/complete",
      tokRunner,{proofPhotoUrl:"/api/v1/delivery-proofs/proof_other_order"},"e02-other-photo");
    assert.equal(wrong.body.code,"DELIVERY_PROOF_REQUIRED");
  }

  // Complete with uploaded proof photo
  const completed = await httpJson(origin, "POST", "/deliveries/" + task.taskId + "/items/" + itemId + "/complete", tokRunner, {
    proofPhotoUrl,
  }, "d09-complete-ok");
  assert.equal(completed.status, 200);
  assert.equal((await read(tokRunner)).status,404);
  assert.equal((await read(tokCustomer)).status,200);
  assert.equal(completed.body.data.status, "delivered");
  assert.equal(completed.body.data.deliveryProofUrl, proofPhotoUrl);
  assert.equal(completed.body.data.merchantOrdersCompleted, true);
  assert.ok(completed.body.data.messageId);

  if (workerDb) {
    const again = await httpJson(origin,"POST","/deliveries/"+task.taskId+"/items/"+itemId+"/complete",
      tokRunner,{proofPhotoUrl},"d09-complete-ok");
    assert.equal(again.body.data.messageId,completed.body.data.messageId);
    assert.equal((await workerDb.one("SELECT count(*)::int n FROM customer_messages WHERE order_id=$1",[orderId])).n,1);
    assert.equal((await workerDb.one("SELECT count(*)::int n FROM settlement_entries WHERE entry_type='runner_payable'")).n,1);
  }

  // 6. Verify merchant order automatically became 'completed'
  const mAfter = await httpJson(origin, "GET", "/merchant/orders", tokMerchantA);
  const moAfter = mAfter.body.data.items.find((x) => x.orderId === orderId);
  assert.equal(moAfter.kitchenStatus, "completed");

  // 7. Verify customer order detail carries deliveryProofUrl
  const cAfter = await httpJson(origin, "GET", "/orders/" + orderId, tokCustomer);
  assert.equal(cAfter.body.data.fulfillmentStatus, "delivered");
  assert.equal(cAfter.body.data.deliveryProofUrl, proofPhotoUrl);

  // 8. Verify customer messages + unreadCount + idempotent read + strict RBAC
  const msgs1 = await httpJson(origin, "GET", "/messages", tokCustomer);
  assert.equal(msgs1.status, 200);
  assert.equal(msgs1.body.data.unreadCount, 1);
  assert.equal(msgs1.body.data.items.length, 1);
  const msg = msgs1.body.data.items[0];
  assert.equal(msg.orderId, orderId);
  assert.equal(msg.orderNo, orderNo);
  assert.match(msg.businessDate,/^\d{4}-\d{2}-\d{2}$/);
  assert.match(msg.displayOrderNo,/^[5-9]\d{2}$/);
  assert.equal(msg.type, "order_delivered");
  assert.match(msg.content, /订单已送达/);
  assert.equal(msg.photoUrl, proofPhotoUrl);
  assert.equal(msg.readAt, null);

  // Non-customer roles get 403
  assert.equal((await httpJson(origin, "GET", "/messages", tokMerchantA)).status, 403);
  assert.equal((await httpJson(origin, "GET", "/messages", tokRunner)).status, 403);
  assert.equal((await httpJson(origin, "GET", "/messages", tokAdmin)).status, 403);
  assert.equal((await httpJson(origin, "POST", "/messages/" + msg.messageId + "/read", tokRunner, {})).status, 403);

  // Mark read (idempotent)
  const read1 = await httpJson(origin, "POST", "/messages/" + msg.messageId + "/read", tokCustomer, {});
  assert.equal(read1.status, 200);
  assert.equal(read1.body.data.unreadCount, 0);
  assert.ok(read1.body.data.readAt);
  const read2 = await httpJson(origin, "POST", "/messages/" + msg.messageId + "/read", tokCustomer, {});
  assert.equal(read2.status, 200);
  assert.equal(read2.body.data.unreadCount, 0);
  assert.equal(read2.body.data.readAt, read1.body.data.readAt);
}

test("D09 end-to-end fulfillment workflow (Mock)", async (t) => {
  await runFulfillmentFlow(t, "mock");
});

if (process.env.H404_PG_TEST_DATABASE_URL) {
  test("D09 end-to-end fulfillment workflow (PostgreSQL)", async (t) => {
    await runFulfillmentFlow(t, "postgres");
  });
}
