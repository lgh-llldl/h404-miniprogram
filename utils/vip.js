"use strict";

const { plans, yuan } = require("../data/vip-config");
const { maskPhone } = require("./format");
const env = require("./env");
const auth = require("./auth");

let devOverrideBaseUrl = "";

// 仅保留开发环境兼容访问器，不包含任何硬编码局域网 IP 或固定令牌。
const mock = {
  get baseURL() {
    return env.resolveApiBaseUrl({ overrideBaseUrl: devOverrideBaseUrl });
  },
  set baseURL(value) {
    devOverrideBaseUrl = typeof value === "string" ? value.trim() : "";
  },
  addressId: "addr_demo_001"
};

function key() {
  return "mini-" + Date.now() + "-" + Math.random().toString(36).slice(2);
}

function sendOnce(url, method, data, token, idemKey, networkMessage) {
  return new Promise((resolve, reject) => {
    const header = {
      Authorization: "Bearer " + token,
      "X-Request-Id": key()
    };
    if (data !== undefined) {
      header["content-type"] = "application/json";
      if (idemKey) header["Idempotency-Key"] = idemKey;
    }
    wx.request({
      url,
      method,
      data,
      header,
      timeout: 6000,
      success(res) {
        resolve(res);
      },
      fail() {
        reject(new Error(networkMessage));
      }
    });
  });
}

function parseApiResult(res) {
  const body = (res && res.data) || {};
  if (res && res.statusCode === 200 && body.code === "OK" && body.data) {
    return { ok: true, data: body.data };
  }
  const err = new Error(body.message || "服务暂不可用，请重试");
  err.code = body.code || (res && res.statusCode === 401 ? "UNAUTHORIZED" : undefined);
  err.statusCode = res ? res.statusCode : 0;
  return { ok: false, error: err };
}

function request(path, data, idempotencyKey) {
  let envVersion;
  let baseURL;
  try {
    envVersion = env.detectEnvVersion();
    baseURL = env.resolveApiBaseUrl({ envVersion, overrideBaseUrl: devOverrideBaseUrl });
  } catch (err) {
    return Promise.reject(err);
  }
  const networkMessage =
    envVersion === "develop" ? "未连接模拟服务，请检查连接后重试" : "网络连接失败，请检查网络后重试";
  const method = data !== undefined ? "POST" : "GET";
  // 写请求的幂等键在首次发送前固定生成，401 自动续期后必须携带完全相同的 Idempotency-Key 重试。
  const idemKey = data !== undefined ? (idempotencyKey || key()) : null;
  const sessionOpts = { envVersion, overrideBaseUrl: devOverrideBaseUrl };

  const handleResponse = async (firstRes) => {
    if (firstRes && firstRes.statusCode === 401) {
      auth.clearSession();
      const refreshed = await auth.ensureSession(Object.assign({ forceRefresh: true }, sessionOpts));
      const retryRes = await sendOnce(baseURL + path, method, data, refreshed.token, idemKey, networkMessage);
      const parsedRetry = parseApiResult(retryRes);
      if (parsedRetry.ok) return parsedRetry.data;
      throw parsedRetry.error;
    }
    const parsed = parseApiResult(firstRes);
    if (parsed.ok) return parsed.data;
    throw parsed.error;
  };

  const cached = auth.getSession();
  if (cached && !auth.isSessionExpired(cached)) {
    return sendOnce(baseURL + path, method, data, cached.token, idemKey, networkMessage).then(handleResponse);
  }
  return auth.ensureSession(sessionOpts).then((session) =>
    sendOnce(baseURL + path, method, data, session.token, idemKey, networkMessage).then(handleResponse)
  );
}

function chinaTime(utc) {
  return utc ? new Date(Date.parse(utc) + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ") : "";
}

function identity() {
  const user = getApp().globalData.userInfo || wx.getStorageSync("h404_user") || {};
  const nick = String(user.nickName || user.nickname || "H404").replace(/1\d{10}/g, maskPhone);
  return { avatar: user.avatarUrl || "", nickname: nick };
}

function agreement(plan) {
  const free = plan.noodleFreeUsesPerPeriod;
  wx.showModal({
    title: "H404付费会员服务协议",
    content: "模拟服务预览 · 不实际收费\n" + plan.name + " ¥" + plan.price + "，仅适用于" + plan.business +
      "。付款确认起" + plan.days + "天内免起送门槛、免配送费。两卡独立，不自动续费，到期后可再购。" +
      (free ? "\n每周期含" + free + "次冲泡服务，面品另计，超出后" + plan.noodleServiceFeeFen / 100 + "元/次，到期清零。" : "") +
      "\n未使用权益可申请退款，已使用权益须人工审核。正式条款待确认。",
    showCancel: false, confirmText: "知道了"
  });
}

function choose(items) {
  return new Promise(resolve => wx.showActionSheet({
    itemList: items, success: res => resolve(res.tapIndex), fail: () => resolve(-1)
  }));
}

// Persist only the in-flight request on this page. Retrying a lost response uses
// the same keys, payment and outcome. A client-side selection grants nothing.
async function pay(page, input, expectedFen) {
  let attempt = page._attempt;
  if (!attempt) {
    const method = await choose(["模拟微信支付", "模拟支付宝支付"]);
    if (method < 0) return { status: "closed" };
    const action = await choose(["模拟支付成功", "模拟支付失败", "取消支付", "模拟处理中"]);
    if (action < 0) return { status: "closed" };
    attempt = {
      key: key(), input, expectedFen, payChannel: ["wechat_mock", "alipay_mock"][method],
      action: ["succeed", "fail", "cancel", "pending"][action]
    };
    page._attempt = attempt;
  } else if (attempt.action === "pending" && attempt.payment) {
    const next = await choose(["模拟支付成功", "模拟支付失败", "取消支付", "继续查询"]);
    attempt.action = ["succeed", "fail", "cancel"][next] || "pending";
  }
  try {
    const root = attempt.input.quoteId ? "/orders" : "/membership/purchases";
    if (!attempt.created) attempt.created = await request(root, attempt.input, attempt.key);
    const target = attempt.created.orderId || attempt.created.purchaseId;
    if (!attempt.payment) {
      attempt.payment = await request(root + "/" + target + "/pay", { payChannel: attempt.payChannel }, attempt.key + "-pay");
    }
    const payment = attempt.payment;
    if (!payment.mock || payment.livePayment !== false || payment.amountFen !== attempt.expectedFen) {
      await request(root + "/" + target + "/cancel", {});
      page._attempt = null;
      throw new Error("金额已变化，请重新确认");
    }
    const result = await request("/mock/payments/" + payment.paymentId + "/" + attempt.action, {});
    if (result.status !== "pending") page._attempt = null;
    if (result.status === "succeeded" && (!result.mock || result.paymentId !== payment.paymentId ||
        result.amountFen !== attempt.expectedFen || (result.orderId || result.membershipPurchaseId) !== target)) {
      throw new Error("付款信息不符，请核对订单");
    }
    return result;
  } catch (err) {
    if (err.code) page._attempt = null;
    throw err;
  }
}

function outcome(status) {
  return ({
    failed: "模拟支付失败", closed: "支付已取消", pending: "付款确认中，请查询结果",
    refund_pending: "付款冲突，已提交退款核对", refunded: "该笔付款已退款"
  })[status] || "请核对付款状态";
}

function quoteInput(cart, channel, noodleQty, buyPass, couponId) {
  const session = auth.getSession();
  const addressId = (session && session.addressId) || mock.addressId;
  return {
    channel, preview: true, addressId, couponId: couponId || null,
    noodleQty, buyPass, passId: plans[channel].passId,
    items: cart.map(line => ({
      skuId: line.id + (channel === "convenience" && line.packs && line.packs[0] ? "::" + line.packs[0] : ""),
      quantity: line.num
    }))
  };
}

function bill(q) {
  const display = {};
  Object.keys(q).filter(k => k.endsWith("Fen")).forEach(k => { display[k.slice(0, -3)] = yuan(q[k]); });
  return display;
}

module.exports = { mock, request, chinaTime, identity, agreement, pay, outcome, quoteInput, bill };
