"use strict";

// 所有本地入口共用，先拒绝生产，再解析可能含凭据的配置。
function localOnly(e = process.env) {
  if (["prod", "production"].includes(e.APP_ENV) || e.NODE_ENV === "production")
    throw Error("PROD_LOCKED");
  if (![undefined, "dev", "test"].includes(e.APP_ENV) ||
      e.H404_PROD_UNLOCK !== undefined || e.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      (e.PGSSLMODE !== undefined && e.PGSSLMODE !== "verify-full"))
    throw Error("INVALID_DEPLOY_CONFIG");
}

function simulationOnly(e = process.env) {
  localOnly(e);
  const flags = {
    H404_PAYMENT_PROVIDER: "mock", H404_LIVE_PAYMENT_ENABLED: "0",
    H404_LIVE_SETTLEMENT: "0", H404_NOTIFICATION_MODE: "test",
    H404_PRINT_MODE: "mock", H404_VOICE_MODE: "mock", H404_WECOM_MODE: "mock",
    H404_WECHAT_LOGIN_ENABLED: "0",
  };
  for (const [key, value] of Object.entries(flags))
    if (e[key] !== undefined && e[key] !== value) throw Error("INVALID_DEPLOY_CONFIG");
  if (e.H404_WECHAT_APP_SECRET || e.H404_WECHATPAY_API_V3_KEY ||
      e.H404_WECHATPAY_PRIVATE_KEY_PATH) throw Error("INVALID_DEPLOY_CONFIG");
}
module.exports = { localOnly, simulationOnly };
