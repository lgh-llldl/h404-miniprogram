"use strict";
const { poolOptions } = require("../db/pool");
function validate(e = process.env) {
  require("../db/runtime").simulationOnly(e);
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
  if (e.H404_WORKBENCH_ACCOUNTS !== undefined &&
      (e.H404_WORKBENCH_ACCOUNTS !== "database" || e.APP_ENV !== "test")) fail();
  checkModes(e);
  return { database, port: Number(e.H404_MOCK_PORT) };
}
function checkModes(e) {
  const fail = () => { throw Error("INVALID_DEPLOY_CONFIG"); };
  const required = {
    H404_DB_MODE: "postgres",
    H404_MOCK_HOST: "127.0.0.1",
    H404_PAYMENT_PROVIDER: "mock",
    H404_LIVE_PAYMENT_ENABLED: "0",
    H404_LIVE_SETTLEMENT: "0",
    H404_NOTIFICATION_MODE: "test",
    H404_WECHAT_LOGIN_MODE: "mock",
    H404_MOCK_FIXTURES: e.H404_WORKBENCH_ACCOUNTS === "database" ? "0" : "1",
  };
  for (const [k, v] of Object.entries(required)) if (e[k] !== v) fail();
  poolOptions(e);
}
function testConfig(e = process.env) {
  require("../db/runtime").localOnly(e);
  if (e.APP_ENV !== "test") throw Error("TEST_ONLY");
  return validate(e);
}
// 仅离线审查 TLS 参数，永远不生成可连接的生产池。
function checkTlsProfile(e) {
  if (e.PGSSLMODE !== "verify-full" || e.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      !/^\/[^\0\r\n]+$/.test(e.PGSSLROOTCERT || "") ||
      /replace|placeholder|\.\./i.test(e.PGSSLROOTCERT))
    throw Error("INVALID_TLS_PROFILE");
}
// 仅离线审查微信正式登录参数，永远不在本地/PROD_LOCKED 下访问公网 jscode2session。
function checkWechatLoginProfile(e = process.env) {
  const enabled = e.H404_WECHAT_LOGIN_ENABLED === "1" || e.H404_WECHAT_LOGIN_MODE === "wechat";
  if (!enabled) return { enabled: false, mode: e.H404_WECHAT_LOGIN_MODE || "mock" };
  const appId = String(e.H404_WECHAT_APP_ID || "").trim();
  const secret = String(e.H404_WECHAT_APP_SECRET || "").trim();
  const apiBase = String(e.H404_API_PUBLIC_BASE_URL || "").trim();
  const badPlaceholder = /replace|placeholder|changeme|example|^mock/i;
  if (!appId || badPlaceholder.test(appId) || !secret || badPlaceholder.test(secret))
    throw Error("INVALID_WECHAT_LOGIN_CONFIG");
  let parsed;
  try {
    parsed = new URL(apiBase);
  } catch {
    throw Error("INVALID_WECHAT_LOGIN_CONFIG");
  }
  const host = parsed.hostname.toLowerCase();
  const localOrLan =
    host === "localhost" ||
    host === "::1" ||
    /^127\.|^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^0\./.test(host);
  if (parsed.protocol !== "https:" || localOrLan)
    throw Error("INVALID_WECHAT_LOGIN_CONFIG");
  throw Error("PROD_LOCKED");
}
module.exports = { checkModes, validate, testConfig, checkTlsProfile, checkWechatLoginProfile };
if (require.main === module) {
  try {
    checkTlsProfile(process.env);
    console.log("TLS_PROFILE_ONLY PROD_LOCKED");
  } catch {
    console.error("INVALID_TLS_PROFILE PROD_LOCKED");
    process.exitCode = 1;
  }
}
