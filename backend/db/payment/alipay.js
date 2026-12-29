"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const { fail } = require("../../mock/lib/quote");
const { guardRefund } = require("./shared");
const { SESSION_MS } = require("./callback_audit");

function disabled() {
  fail("LIVE_PAYMENT_DISABLED", "正式支付关闭", 503);
}

function alipay(env) {
  function read(name, parse = (x) => x) {
    const key = "H404_ALIPAY_" + name;
    try {
      const value = env[key];
      if (value?.trim()) {
        const parsed = parse(value);
        if (parsed) return parsed;
      }
    } catch {
      /* Never expose file paths or OpenSSL errors. */
    }
    fail("INVALID_PAYMENT_CONFIG", key, 503);
  }
  const appId = read("APP_ID", (x) => /^[a-zA-Z0-9]+$/.test(x) && x);
  function rsa(key) {
    return key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 2048 && key;
  }
  let merchant;
  let platform;
  function keys() {
    merchant ||= read("PRIVATE_KEY_PATH", (x) => rsa(crypto.createPrivateKey(fs.readFileSync(x))));
    platform ||= read("PUBLIC_KEY_PATH", (x) => {
      const pem = fs.readFileSync(x, "utf8");
      if (pem.includes("BEGIN CERTIFICATE")) return rsa(new crypto.X509Certificate(pem).publicKey);
      if (pem.includes("PRIVATE KEY")) return false;
      return rsa(crypto.createPublicKey(pem));
    });
    return { merchant, platform };
  }

  function sortedContent(params) {
    return Object.keys(params)
      .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== undefined && params[k] !== "")
      .sort()
      .map((k) => k + "=" + params[k])
      .join("&");
  }

  function signParams(params) {
    const { merchant: key } = keys();
    const content = sortedContent(params);
    const sign = crypto.sign("RSA-SHA256", Buffer.from(content), key).toString("base64");
    return { ...params, sign, sign_type: "RSA2" };
  }

  function verifyParams(params) {
    if (!params || typeof params !== "object" || Array.isArray(params))
      fail("INVALID_SIGNATURE", "支付宝验签失败", 403);
    const sign = params.sign;
    const signType = params.sign_type || "RSA2";
    if (typeof sign !== "string" || signType !== "RSA2")
      fail("INVALID_SIGNATURE", "支付宝验签失败", 403);
    const { platform: key } = keys();
    let ok = false;
    try {
      ok = crypto.verify("RSA-SHA256", Buffer.from(sortedContent(params)), key, Buffer.from(sign, "base64"));
    } catch {
      ok = false;
    }
    if (!ok) fail("INVALID_SIGNATURE", "支付宝验签失败", 403);
    return true;
  }

  function parseNotifyTime(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) return value;
    if (typeof value !== "string" || !value.trim()) return null;
    if (/^\d+$/.test(value)) return Number(value) * (value.length <= 10 ? 1000 : 1);
    const ms = Date.parse(value.includes("T") ? value : value.replace(" ", "T") + "+08:00");
    return Number.isNaN(ms) ? null : ms;
  }

  function yuanToFen(total) {
    if (typeof total === "number" && Number.isSafeInteger(total)) return total;
    if (typeof total !== "string" || !/^\d+(\.\d{1,2})?$/.test(total)) return null;
    const [y, f = ""] = total.split(".");
    return Number(y) * 100 + Number((f + "00").slice(0, 2));
  }

  function receipt(params, expected) {
    verifyParams(params);
    const notifyMs = parseNotifyTime(params.notify_time || params.timestamp);
    if (notifyMs == null || Math.abs(Date.now() - notifyMs) > SESSION_MS)
      fail("INVALID_SIGNATURE", "支付宝回调时间窗外，疑似重放", 403);
    if (params.app_id !== appId) fail("PROVIDER_ORDER_MISMATCH", "支付宝应用不匹配", 409);
    const amountFen = yuanToFen(params.total_amount);
    const status = params.trade_status === "TRADE_SUCCESS" || params.trade_status === "TRADE_FINISHED"
      ? "succeeded"
      : params.trade_status === "TRADE_CLOSED"
        ? "cancelled"
        : params.trade_status === "WAIT_BUYER_PAY"
          ? "pending"
          : null;
    if (!status || typeof params.out_trade_no !== "string" || !params.out_trade_no ||
        typeof params.trade_no !== "string" || !params.trade_no.trim() ||
        amountFen == null || amountFen < 0)
      fail("PROVIDER_ORDER_MISMATCH", "支付宝交易信息不匹配", 409);
    if (expected) {
      if (expected.paymentNo && expected.paymentNo !== params.out_trade_no)
        fail("PROVIDER_ORDER_MISMATCH", "支付宝交易信息不匹配", 409);
      if (expected.amountFen !== undefined && expected.amountFen !== amountFen)
        fail("PROVIDER_ORDER_MISMATCH", "支付宝交易信息不匹配", 409);
    }
    return {
      paymentNo: params.out_trade_no,
      channel: "alipay_mock",
      channelTradeNo: params.trade_no,
      currency: "CNY",
      amountFen,
      result: status,
      notifyId: params.notify_id,
      notifyTime: notifyMs,
    };
  }

  async function verifyCallback(raw, expected) {
    return receipt(raw, expected);
  }

  async function rejectLive() {
    disabled();
  }

  return {
    appId,
    signParams,
    verifyParams,
    verifyCallback,
    prepay: rejectLive,
    queryOrder: rejectLive,
    closeOrder: rejectLive,
    async refund(p) {
      guardRefund(p);
      return rejectLive();
    },
    queryRefund: rejectLive,
  };
}

module.exports = { alipay };
