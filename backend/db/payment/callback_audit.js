"use strict";
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const { fail } = require("../../mock/lib/quote");

const SECRET_KEYS = /^(sign|signature|paySign|password|secret|private_key|api_v3_key|authorization|ciphertext|resource)$/i;
const SESSION_MS = 5 * 60 * 1000;

function digestOf(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function redactValue(key, value) {
  if (SECRET_KEYS.test(key)) return "[REDACTED]";
  if (value && typeof value === "object" && !Array.isArray(value)) return redact(value);
  if (Array.isArray(value)) return value.map((item, i) => redactValue(String(i), item));
  if (typeof value === "string" && value.includes("BEGIN ") && value.includes("KEY")) return "[REDACTED]";
  return value;
}

function redact(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload ?? null;
  const out = {};
  for (const [key, value] of Object.entries(payload)) out[key] = redactValue(key, value);
  return out;
}

function equalHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length % 2) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

function callbackIdentity(provider, raw) {
  if (provider === "wechat_v3") {
    const headers = raw?.headers || {};
    const h = headers instanceof Map ? Object.fromEntries(headers) : headers;
    const get = (name) => {
      const hit = Object.entries(h).find(([k]) => k.toLowerCase() === name.toLowerCase());
      return hit ? hit[1] : undefined;
    };
    const nonce = get("Wechatpay-Nonce");
    const serial = get("Wechatpay-Serial");
    const ts = get("Wechatpay-Timestamp");
    if (!nonce || !serial || !ts) fail("INVALID_SIGNATURE", "回调缺少防重放头", 403);
    return { callbackId: ["wx", serial, nonce, ts].join(":"), headerTimestamp: new Date(Number(ts) * 1000) };
  }
  if (provider === "alipay") {
    const notifyId = raw?.notify_id || raw?.notifyId;
    const outTradeNo = raw?.out_trade_no || raw?.outTradeNo;
    const ts = raw?.notify_time || raw?.timestamp;
    if (!notifyId || !outTradeNo) fail("INVALID_SIGNATURE", "支付宝回调缺少 notify_id", 403);
    const headerTimestamp = ts ? new Date(ts) : null;
    if (headerTimestamp && Number.isNaN(headerTimestamp.getTime())) fail("INVALID_SIGNATURE", "支付宝回调时间无效", 403);
    return { callbackId: ["ali", notifyId, outTradeNo].join(":"), headerTimestamp };
  }
  const paymentId = raw?.paymentId ?? raw?.id;
  const signature = raw?.signature;
  const timestamp = raw?.timestamp;
  if (!paymentId || typeof signature !== "string" || !Number.isSafeInteger(timestamp))
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  if (Math.abs(Date.now() - timestamp) > SESSION_MS) fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  return {
    callbackId: ["mock", paymentId, signature, String(timestamp)].join(":"),
    headerTimestamp: new Date(timestamp),
  };
}

async function persistCallbackAudit(tx, {
  provider,
  channel,
  paymentId = null,
  raw,
  result = "recorded",
  callbackId,
  headerTimestamp = null,
}) {
  if (!["mock", "wechat_v3", "alipay"].includes(provider)) fail("VALIDATION_ERROR", "支付提供方无效", 400);
  if (!["wechat_mock", "alipay_mock"].includes(channel)) fail("VALIDATION_ERROR", "支付渠道无效", 400);
  // Additive 0022 table may be absent during intentional legacy upgrade fixtures (0001-0008 only).
  const present = await tx.one("SELECT to_regclass('payment_callback_audits') IS NOT NULL AS ok");
  if (!present?.ok) {
    return { id: null, duplicate: false, digestMatch: true, skipped: true, callbackId: callbackId || null };
  }
  const identity = callbackId
    ? { callbackId, headerTimestamp }
    : callbackIdentity(provider, raw);
  if (identity.headerTimestamp && Math.abs(Date.now() - identity.headerTimestamp.getTime()) > SESSION_MS)
    fail("INVALID_SIGNATURE", "回调时间窗外，疑似重放", 403);

  const redacted = redact(raw);
  const digest = digestOf(redacted);
  const id = randomUUID();
  const sql = `INSERT INTO payment_callback_audits (id, payment_id, provider, callback_id, channel, header_timestamp, result, redacted_payload, digest) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT (provider, callback_id) DO NOTHING RETURNING id`;
  const inserted = await tx.query(sql, [
    id, paymentId, provider, identity.callbackId, channel,
    identity.headerTimestamp, result, JSON.stringify(redacted), digest,
  ]);
  if (!inserted.rowCount) {
    const existing = await tx.one(
      `SELECT id, digest, result FROM payment_callback_audits WHERE provider=$1 AND callback_id=$2`,
      [provider, identity.callbackId],
    );
    return {
      id: existing.id,
      duplicate: true,
      digestMatch: equalHex(existing.digest, digest),
      priorResult: existing.result,
      callbackId: identity.callbackId,
    };
  }
  return { id, duplicate: false, digestMatch: true, callbackId: identity.callbackId };
}

module.exports = {
  redact, digestOf, equalHex, callbackIdentity, persistCallbackAudit, SESSION_MS,
};
