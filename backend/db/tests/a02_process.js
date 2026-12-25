"use strict";
process.env.H404_MOCK_FIXTURES = "1";

const http = require("node:http");
const { createPool } = require("../pool");
const { createDal } = require("../dal");
const { createOrderPersistence } = require("../pg_orders");
const { start } = require("../../mock/server");

const CUSTOMER = "mock-customer-usr_customer_demo";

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
        "X-Request-Id": "req_a02_child_" + Math.random().toString(16).slice(2)
      }, headers || {}, payload ? { "Content-Length": Buffer.byteLength(payload) } : {})
    }, (res) => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main(action, schema, orderId) {
  const pool = createPool({ test: true, schema });
  const db = createDal(pool);
  const persistence = createOrderPersistence({ db });
  let server;
  try {
    server = await start(0, { persistence });
    const port = server.address().port;
    const auth = { Authorization: "Bearer " + CUSTOMER };
    if (action === "write") {
      const quote = await request(port, "POST", "/api/v1/checkout/quote", {
        channel: "hot_food",
        items: [{ skuId: "sku_hot_test_1500", quantity: 1 }],
        addressId: "addr_demo_001",
        couponId: null,
        noodleQty: 0
      }, auth);
      if (quote.status !== 200) throw new Error("QUOTE_FAILED_" + quote.status);
      const created = await request(port, "POST", "/api/v1/orders", {
        quoteId: quote.body.data.quoteId
      }, { ...auth, "Idempotency-Key": "child-create-" + quote.body.data.quoteId });
      if (created.status !== 200) throw new Error("CREATE_FAILED_" + created.status);
      const pay = await request(port, "POST", "/api/v1/orders/" + created.body.data.orderId + "/pay", {
        payChannel: "wechat_mock"
      }, { ...auth, "Idempotency-Key": "child-pay-" + created.body.data.orderId });
      if (pay.status !== 200) throw new Error("PAY_FAILED_" + pay.status);
      const paid = await request(port, "POST", "/api/v1/mock/payments/" + pay.body.data.paymentId + "/succeed", {}, auth);
      if (paid.status !== 200) throw new Error("SUCCEED_FAILED_" + paid.status);
      const counts = await db.one(
        `SELECT (SELECT count(*)::int FROM orders) AS orders,
                (SELECT count(*)::int FROM payments) AS payments,
                (SELECT count(*)::int FROM outbox_events WHERE status = 'pending') AS pending_events`
      );
      return {
        orderId: created.body.data.orderId,
        paymentId: pay.body.data.paymentId,
        orders: counts.orders,
        payments: counts.payments,
        pendingEvents: counts.pending_events
      };
    }
    if (action === "read") {
      if (!orderId) throw new Error("ORDER_ID_REQUIRED");
      const order = await request(port, "GET", "/api/v1/orders/" + orderId, undefined, auth);
      if (order.status !== 200) throw new Error("READ_ORDER_FAILED_" + order.status);
      const outbox = await request(port, "GET", "/api/v1/events/outbox?pageSize=50", undefined,
        { Authorization: "Bearer mock-admin-adm_demo" });
      if (outbox.status !== 200) throw new Error("READ_OUTBOX_FAILED_" + outbox.status);
      const payment = await db.one(
        "SELECT status, amount_fen FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1",
        [orderId]
      );
      return {
        orderId: order.body.data.orderId,
        orderPaymentStatus: order.body.data.paymentStatus,
        paymentStatus: payment ? payment.status : null,
        amountFen: payment ? payment.amount_fen : null,
        paymentRecords: (await db.one("SELECT count(*)::int AS n FROM payments WHERE order_id = $1", [orderId])).n,
        pendingEvents: (await db.one("SELECT count(*)::int AS n FROM outbox_events WHERE status = 'pending'")).n,
        eventTypes: [...new Set(outbox.body.data.items.map(row => row.eventType))].sort()
      };
    }
    throw new Error("UNKNOWN_ACTION");
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
}

main(...process.argv.slice(2)).then(value => {
  console.log(JSON.stringify(value));
}).catch(error => {
  console.error(/^[A-Z0-9_]{4,60}$/.test(error.message) ? error.message : "A02_CHILD_FAILED");
  process.exitCode = 1;
});