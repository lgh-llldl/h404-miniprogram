"use strict";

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
        "X-Request-Id": "req_a03_child_" + Math.random().toString(16).slice(2)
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
        channel: "convenience",
        items: [{ skuId: "shop-noodles::普通桶", quantity: 2 }],
        addressId: "addr_demo_001",
        couponId: null,
        noodleQty: 1,
        buyPass: true
      }, auth);
      if (quote.status !== 200) throw new Error("QUOTE_FAILED_" + quote.status);
      const created = await request(port, "POST", "/api/v1/orders", {
        quoteId: quote.body.data.quoteId,
        agreed: true
      }, { ...auth, "Idempotency-Key": "child-create-" + quote.body.data.quoteId });
      if (created.status !== 200) throw new Error("CREATE_FAILED_" + created.status);
      const pay = await request(port, "POST", "/api/v1/orders/" + created.body.data.orderId + "/pay", {
        payChannel: "wechat_mock"
      }, { ...auth, "Idempotency-Key": "child-pay-" + created.body.data.orderId });
      if (pay.status !== 200) throw new Error("PAY_FAILED_" + pay.status);
      const paid = await request(port, "POST", "/api/v1/mock/payments/" + pay.body.data.paymentId + "/succeed", {}, auth);
      if (paid.status !== 200) throw new Error("SUCCEED_FAILED_" + paid.status);
      const me = await request(port, "GET", "/api/v1/membership/me", undefined, auth);
      const counts = await db.one(
        `SELECT (SELECT count(*)::int FROM memberships) AS memberships,
                (SELECT count(*)::int FROM membership_purchases) AS purchases,
                (SELECT count(*)::int FROM orders) AS orders,
                (SELECT count(*)::int FROM payments) AS payments,
                (SELECT count(*)::int FROM entitlement_ledger) AS ledger,
                (SELECT count(*)::int FROM outbox_events WHERE status = 'pending') AS pending_events`
      );
      return {
        orderId: created.body.data.orderId,
        paymentId: pay.body.data.paymentId,
        purchaseId: created.body.data.membershipPurchaseId,
        remaining: me.body.data.items.find(row => row.channel === "convenience").remainingFreeNoodleUses,
        memberships: counts.memberships,
        purchases: counts.purchases,
        orders: counts.orders,
        payments: counts.payments,
        ledger: counts.ledger,
        pendingEvents: counts.pending_events
      };
    }
    if (action === "read") {
      if (!orderId) throw new Error("ORDER_ID_REQUIRED");
      const order = await request(port, "GET", "/api/v1/orders/" + orderId, undefined, auth);
      if (order.status !== 200) throw new Error("READ_ORDER_FAILED_" + order.status);
      const me = await request(port, "GET", "/api/v1/membership/me", undefined, auth);
      if (me.status !== 200) throw new Error("READ_MEMBERSHIP_FAILED_" + me.status);
      const convenience = me.body.data.items.find(row => row.channel === "convenience");
      const payment = await db.one(
        "SELECT status, amount_fen FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1",
        [orderId]
      );
      const membership = await db.one(
        "SELECT id, status, start_at, expires_at FROM memberships WHERE channel = 'convenience'"
      );
      return {
        orderId: order.body.data.orderId,
        orderPaymentStatus: order.body.data.paymentStatus,
        totalFen: order.body.data.totalFen,
        passFen: order.body.data.passFen,
        paymentStatus: payment ? payment.status : null,
        amountFen: payment ? payment.amount_fen : null,
        membershipActive: convenience.active,
        remaining: convenience.remainingFreeNoodleUses,
        membershipStatus: membership ? membership.status : null,
        startAt: membership ? membership.start_at.toISOString() : null,
        expiresAt: membership ? membership.expires_at.toISOString() : null,
        pendingEvents: (await db.one("SELECT count(*)::int AS n FROM outbox_events WHERE status = 'pending'")).n,
        memberships: (await db.one("SELECT count(*)::int AS n FROM memberships")).n,
        purchases: (await db.one("SELECT count(*)::int AS n FROM membership_purchases")).n,
        payments: (await db.one("SELECT count(*)::int AS n FROM payments")).n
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
  console.error(/^[A-Z0-9_]{4,60}$/.test(error.message) ? error.message : "A03_CHILD_FAILED");
  process.exitCode = 1;
});
