"use strict";
const { poolOptions } = require("../db/pool");
function validate(e = process.env) {
  const fail = () => {
    throw Error("INVALID_DEPLOY_CONFIG");
  };
  let u, password;
  try {
    u = new URL(e.DATABASE_URL);
    password = decodeURIComponent(u.password);
  } catch {
    fail();
  }
  if (
    !password.trim() ||
    /replace|placeholder|changeme|example|^password$|^default$|[<>]/i.test(
      password,
    ) ||
    !/^postgres(ql)?:$/.test(u.protocol) ||
    u.search ||
    u.hash
  )
    fail();
  if (e.APP_ENV === "prod") {
    if (
      e.PGSSLMODE !== "verify-full" ||
      !e.PGSSLROOTCERT?.startsWith("/") ||
      e.H404_PAYMENT_PROVIDER !== "wechatpay" ||
      [password, e.H404_SESSION_SECRET, e.H404_PROD_UNLOCK].some(
        (v) =>
          !v ||
          v.length < 32 ||
          /mock|test|default|replace|placeholder/i.test(v),
      )
    )
      fail();
    // A11 无生产解锁值，即使任意设置环境变量也不可放行。
    throw Error("PROD_LOCKED");
  }
  const database = { dev: "h404_pgtest_dev", test: "h404_test_a11" }[e.APP_ENV];
  if (
    !["dev", "test"].includes(e.APP_ENV) ||
    u.hostname !== "127.0.0.1" ||
    u.port !== "5441" ||
    u.username !== "h404_a11" ||
    u.pathname !== "/" + database ||
    !/^\d{1,5}$/.test(e.H404_MOCK_PORT) ||
    +e.H404_MOCK_PORT < 1 ||
    +e.H404_MOCK_PORT > 65535
  )
    fail();
  const required = {
    H404_DB_MODE: "postgres",
    H404_MOCK_HOST: "127.0.0.1",
    H404_PAYMENT_PROVIDER: "mock",
    H404_LIVE_PAYMENT_ENABLED: "0",
    H404_LIVE_SETTLEMENT: "0",
    H404_NOTIFICATION_MODE: "test",
    H404_WECHAT_LOGIN_MODE: "mock",
    H404_MOCK_FIXTURES: "1",
  };
  for (const [k, v] of Object.entries(required)) if (e[k] !== v) fail();
  poolOptions(e);
  return { database, password, port: Number(e.H404_MOCK_PORT) };
}
function testConfig(e = process.env) {
  if (e.APP_ENV !== "test") throw Error("TEST_ONLY");
  return validate(e);
}
module.exports = { validate, testConfig };
