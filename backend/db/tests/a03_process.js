"use strict";
process.env.H404_MOCK_FIXTURES = "1";

const { start } = require("../../mock/server");

start(0, { testSchema: process.argv[2] }).then(server => {
  for (const key of ["orders", "quotes", "payments", "memberships", "membershipPurchases",
    "entitlements", "refunds", "events", "merchantOrders", "idempotency"]) {
    Object.defineProperty(server.h404State, key, { get() { throw Error("memory access " + key); } });
  }
  process.send(server.address().port);
});
