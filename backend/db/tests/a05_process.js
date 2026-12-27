"use strict";

if (process.env.H404_WECHAT_APP_ID?.startsWith("stub-")) {
  global.fetch = async () => Response.json({ openid: "fixture-openid" });
  process.env.H404_WECHAT_APP_SECRET = "stub-only";
}
const { start } = require("../../mock/server");

start(0, { testSchema: process.argv[2] }).then((server) => {
  for (const key of [
    "orders",
    "quotes",
    "payments",
    "memberships",
    "membershipPurchases",
    "entitlements",
    "refunds",
    "events",
    "merchantOrders",
    "idempotency",
    "users",
    "roles",
    "sessions",
    "addresses",
    "auditLogs",
    "applications",
    "merchants",
    "runners",
    "tasks",
    "identities",
    "merchantMembers",
  ]) {
    Object.defineProperty(server.h404State, key, {
      get() {
        throw Error("memory access " + key);
      },
    });
  }
  process.send(server.address().port);
});
