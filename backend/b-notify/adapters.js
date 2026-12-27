"use strict";

// C04 simulated external adapters. No SDK, no network, no credentials.
// WeCom self-built app, WeChat subscription message, cloud printer and phone reminder
// are all mock transports. Live modes are refused while PROD_LOCKED applies.
const { randomUUID } = require("node:crypto");
const { localOnly, simulationOnly } = require("../db/runtime");
const { check, id } = require("./facts");

const ADAPTERS = Object.freeze(["wecom", "subscription", "cloud_print", "phone"]);
// Existing B02-1 journal channels mapped onto the external adapter that would carry them.
// mock_page is an in-app order page update and is not an external notification.
const CHANNEL_ADAPTER = Object.freeze({
  mock_staff: "wecom", mock_merchant: "wecom", mock_runner: "wecom",
  mock_subscription: "subscription", cloud_print: "cloud_print", phone: "phone"
});
const SEND_RESULTS = new Set(["accepted", "failed_retryable", "failed_permanent", "unknown"]);
const QUERY_RESULTS = new Set(["delivered", "not_delivered", "unknown"]);
const PHONE_SCRIPT = "您好，您有待处理的 H404 订单，请打开工作台确认。";
const SENSITIVE_ALWAYS = /contactName|contactPhone|deliveryCode|pickupCode|phone|mobile|openid|secret|token|1\d{10}/i;
const SENSITIVE_DORM = /roomNo|bedLabel|address|寝室|床位|号楼|号寝|号床/i;

function simulationGate(env = process.env) {
  localOnly(env); // throws PROD_LOCKED for prod/production
  simulationOnly(env); // throws INVALID_DEPLOY_CONFIG for any live notify/print/voice/wecom mode
  check(env.H404_LIVE_NOTIFY_ENABLED !== "1" && env.H404_AUTO_VOICE_CALL !== "1", "LIVE_NOTIFY_DISABLED");
  return true;
}

function adapterFor(channel) {
  return CHANNEL_ADAPTER[channel] ?? null;
}

function safeText(value, recipientRef = "") {
  check(typeof value === "string" && value.length > 0 && value.length <= 200, "BAD_CONTENT");
  check(!SENSITIVE_ALWAYS.test(value), "SENSITIVE_CONTENT");
  if (!String(recipientRef).startsWith("runner:")) {
    check(!SENSITIVE_DORM.test(value), "SENSITIVE_CONTENT");
  }
  return value;
}

// Build the minimal provider payload. Recipient is an opaque member/user reference,
// never a phone number. Workbench links carry no credential.
function buildPayload(job) {
  check(ADAPTERS.includes(job.adapter), "UNKNOWN_ADAPTER");
  const recipientRef = job.recipientRef;
  check(typeof recipientRef === "string" && /^[a-zA-Z0-9_:-]{1,160}$/.test(recipientRef), "BAD_RECIPIENT");
  check(!/^all$|^@all$|^\*$/i.test(recipientRef), "BROADCAST_FORBIDDEN");
  const base = { adapter: job.adapter, idempotencyKey: job.idempotencyKey, recipientRef,
    orderRef: job.orderId ?? null, purpose: id(job.purpose) };
  if (job.adapter === "wecom") {
    return { ...base, msgtype: "textcard", toUser: recipientRef, toParty: null, toTag: null,
      title: "H404 工作台提醒", description: safeText(job.summary, recipientRef),
      workbenchPath: "/pages/orders/detail?ref=" + encodeURIComponent(job.orderId ?? ""), reauthRequired: true };
  }
  if (job.adapter === "subscription") {
    check(typeof job.grantId === "string" && job.grantId.length, "SUBSCRIPTION_NOT_AUTHORIZED");
    return { ...base, templateKey: id(job.templateKey || "order_status"), grantId: id(job.grantId),
      data: { status: safeText(job.summary) } };
  }
  if (job.adapter === "cloud_print") {
    check(typeof job.merchantId === "string", "DEVICE_NOT_BOUND");
    return { ...base, merchantId: id(job.merchantId), deviceBinding: "merchant:" + id(job.merchantId),
      batchId: id(job.batchId), copy: job.copy === true, content: job.content ?? null };
  }
  return { ...base, script: PHONE_SCRIPT, contactRef: recipientRef };
}

// Simulated provider. script maps idempotencyKey -> behaviour for tests:
//   "ok" | "fail" | "permanent" | "unknown_delivered" | "unknown_not_delivered" | "unknown_forever" | "throw"
function createMockTransport(script = new Map(), log = []) {
  const truth = new Map();
  return {
    log,
    async send(payload) {
      const mode = script.get(payload.idempotencyKey) ?? "ok";
      const providerRequestId = "mock_" + payload.adapter + "_" + randomUUID();
      log.push({ action: "send", adapter: payload.adapter, idempotencyKey: payload.idempotencyKey, providerRequestId });
      if (mode === "throw") throw new Error("MOCK_PROVIDER_DOWN");
      if (mode === "fail") return { result: "failed_retryable", providerRequestId, reason: "MOCK_SEND_FAILED" };
      if (mode === "permanent") return { result: "failed_permanent", providerRequestId, reason: "MOCK_RECIPIENT_UNREACHABLE" };
      if (mode.startsWith("unknown")) {
        truth.set(payload.idempotencyKey, mode === "unknown_delivered" ? "delivered" :
          mode === "unknown_not_delivered" ? "not_delivered" : "unknown");
        return { result: "unknown", providerRequestId, reason: "MOCK_RECEIPT_TIMEOUT" };
      }
      truth.set(payload.idempotencyKey, "delivered");
      return { result: "accepted", providerRequestId, reason: null };
    },
    async query(payload) {
      log.push({ action: "query", adapter: payload.adapter, idempotencyKey: payload.idempotencyKey });
      return { result: truth.get(payload.idempotencyKey) ?? "unknown" };
    }
  };
}

function createAdapters({ transport = createMockTransport(), env = process.env } = {}) {
  simulationGate(env);
  const sent = new Map(); // idempotencyKey -> provider receipt (adapter-side dedupe)
  async function send(job) {
    const payload = buildPayload(job);
    const prior = sent.get(job.idempotencyKey);
    if (prior && prior.result === "accepted") return { ...prior, deduplicated: true };
    const start = performance.now();
    let receipt;
    try {
      receipt = await transport.send(payload);
    } catch {
      receipt = { result: "unknown", providerRequestId: null, reason: "PROVIDER_ERROR_RECEIPT_UNKNOWN" };
    }
    check(receipt && SEND_RESULTS.has(receipt.result), "BAD_PROVIDER_RESULT");
    const out = { result: receipt.result, providerRequestId: receipt.providerRequestId ?? null,
      reason: receipt.reason ?? null, elapsedMs: Math.round(performance.now() - start), deduplicated: false };
    if (out.result === "accepted") sent.set(job.idempotencyKey, out);
    return out;
  }
  async function query(job) {
    const payload = buildPayload(job);
    let receipt;
    try {
      receipt = await transport.query(payload);
    } catch {
      receipt = { result: "unknown" };
    }
    check(receipt && QUERY_RESULTS.has(receipt.result), "BAD_PROVIDER_RESULT");
    if (receipt.result === "delivered") sent.set(job.idempotencyKey, { result: "accepted", providerRequestId: null });
    return { result: receipt.result };
  }
  return Object.freeze({ send, query, mode: "mock" });
}

module.exports = { ADAPTERS, CHANNEL_ADAPTER, PHONE_SCRIPT, adapterFor, buildPayload,
  createAdapters, createMockTransport, simulationGate };
