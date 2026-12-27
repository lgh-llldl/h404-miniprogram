"use strict";
const { fail } = require("../../mock/lib/quote");
const { mock } = require("./mock");
const { wechat } = require("./wechat");
const { alipay } = require("./alipay");

const { guardRefund, reconcileRefund } = require("./shared");
function guard(input, header) {
  const mini = [header, input.clientContext, input.client, input.clientType].includes("wechat_miniprogram");
  if (mini && (/^alipay/i.test(input.payChannel ?? input.channel) || input.redirectUrl || input.cashierUrl))
    fail("ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM", "微信小程序禁止支付宝及收银台跳转", 400);
}
function reconcile(local, remote) {
  if (local && ("channel_refund_no" in local || "refund_no" in local)) return reconcileRefund(local, remote);
  if (!local) return "missing_local";
  if (!remote) return "missing_provider";
  if (remote.amountFen !== local.amount_fen) return "amount_mismatch";
  if (
    (remote.paymentNo != null && remote.paymentNo !== local.payment_no) ||
    remote.channel !== local.channel ||
    remote.status !== local.status ||
    (local.payment_no?.startsWith("WXTEST") && local.status === "succeeded" && !local.channel_trade_no?.trim()) ||
    (local.channel_trade_no && remote.channelTradeNo !== local.channel_trade_no)
  )
    return "pending";
  return "matched";
}
function providerName(env) {
  const provider = env.H404_PAYMENT_PROVIDER ?? "mock";
  if (!["mock", "wechat_v3", "alipay"].includes(provider))
    fail("INVALID_PAYMENT_CONFIG", "H404_PAYMENT_PROVIDER", 503);
  return provider;
}
function disabled() {
  fail("LIVE_PAYMENT_DISABLED", "正式支付关闭", 503);
}
function createAdapter({ env = process.env, db, transport } = {}) {
  require("../runtime").localOnly(env);
  const provider = providerName(env);
  const enabled = env.H404_LIVE_PAYMENT_ENABLED === "1";
  const common = {
    provider,
    reconcile,
    reconcileRefund,
    describeConfig: () => ({ provider, liveRequested: enabled, transportInjected: !!transport }),
  };
  if (provider === "mock") {
    const adapter = mock();
    return {
      ...common,
      ...adapter,
      async prepay(payment) {
        guard(payment);
        return adapter.prepay(payment);
      },
    };
  }
  if (provider === "alipay") {
    const adapter = alipay(env);
    return {
      ...common,
      ...adapter,
      async prepay(payment) {
        guard({ ...payment, payChannel: "alipay" });
        return adapter.prepay(payment);
      },
      async refund(p) {
        guardRefund(p);
        guard({ ...p, payChannel: "alipay" });
        return adapter.refund(p);
      },
    };
  }
  const timeoutMs = 10000;
  const refundLeaseMs = Number(env.H404_WECHATPAY_REFUND_LEASE_MS ?? 60000);
  if (!Number.isSafeInteger(refundLeaseMs) || refundLeaseMs <= require("./shared").sendDeadlineMs || refundLeaseMs > 2147483647)
    fail("INVALID_PAYMENT_CONFIG", "H404_WECHATPAY_REFUND_LEASE_MS", 503);

  async function send(request, refundQuery = false, claim) {
    if (
      !enabled ||
      !transport ||
      !(await db?.one("SELECT enabled FROM feature_gates WHERE gate_key='live_payment'"))?.enabled
    )
      disabled();
    if (claim) {
      // Discount the entire DB round trip, including pool wait and delayed delivery.
      const start = performance.now();
      const row = await claim.verify();
      const now = performance.now();
      const required = timeoutMs + 500;
      if (claim.signal.aborted || claim.end - now <= required ||
          !(Number(row?.remaining) - (now - start) > required))
        fail("ORDER_STATE_CONFLICT", "发送权已失效或剩余时间不足", 409);
    }
    let response, timer;
    try {
      const controller = new AbortController();
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException("Transport timeout", "TimeoutError"));
          controller.abort();
        }, timeoutMs);
      });
      const signal = claim ? AbortSignal.any([controller.signal, claim.signal]) : controller.signal;
      response = await Promise.race([transport(request, { signal }), deadline]);
    } catch (e) {
      const timeout = e?.code === "ETIMEDOUT" || ["AbortError", "TimeoutError"].includes(e?.name);
      fail(timeout ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR", "渠道通信失败", 502);
    } finally {
      clearTimeout(timer);
    }
    if (refundQuery && response?.status === 404) return response;
    if (!(response?.status >= 200 && response.status < 300)) fail("PROVIDER_REJECTED", "渠道拒绝", 502);
    return response;
  }
  return { ...common, refundLeaseMs, ...wechat(env, send) };
}
function serverAdapter() {
  require("../runtime").simulationOnly();
  const adapter = createAdapter();
  if (adapter.provider !== "mock") disabled();
  return adapter;
}
module.exports = {
  createAdapter,
  serverAdapter,
  guard,
  runReconciliation: require("./reconcile_runner").runReconciliation,
  persistCallbackAudit: require("./callback_audit").persistCallbackAudit,
  redactCallback: require("./callback_audit").redact,
};
