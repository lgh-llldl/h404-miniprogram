"use strict";

const { plans, yuan } = require("../data/vip-config");
const { maskPhone } = require("./format");
const env = require("./env");
const auth = require("./auth");
const { storeVariant } = require("./cart");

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
    const phone = require("./phoneTest");
    if (phone.enabled && url === phone.base + "/checkout/quote" && data?.addressId === mock.addressId) {
      const current = auth.getSession();
      if (current?.token !== token || !current.addressId) return reject(new Error("请重新登录 TEST 账号"));
      data = { ...data, addressId: current.addressId };
    }
    phone.request(wx, {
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

function request(path, data, idempotencyKey, batch) {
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
    if (!batch && firstRes && firstRes.statusCode === 401) {
      if (cached && auth.getSession()?.token !== cached.token) {
        throw Object.assign(new Error("会话已变更"), {statusCode:401});
      }
      auth.clearSession();
      const refreshed = await auth.ensureSession(Object.assign({ forceRefresh: true }, sessionOpts));
      if (require("./phoneTest").enabled && (!cached || refreshed.userId !== cached.userId)) {
        throw Object.assign(new Error("测试账号已切换，请重新操作"), {statusCode:401});
      }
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
  if (batch && (!cached || cached.token !== batch.token || auth.isSessionExpired(cached))) {
    return Promise.reject(Object.assign(new Error("会话已变更"),{statusCode:401}));
  }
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

// D05：会员协议改为打开完整协议页（pages/vip-agreement），不再弹出含占位文案的简版弹窗。
// 打开协议页不会勾选任何协议或月卡选项。
function agreement(plan) {
  const channel = plan && plan.channel === "convenience" ? "convenience" : "hot_food";
  wx.navigateTo({ url: "/pages/vip-agreement/vip-agreement?channel=" + channel });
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
    if (result && !result.deliveryCode && attempt.created && attempt.created.deliveryCode) {
      return { ...result, deliveryCode: attempt.created.deliveryCode };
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
      skuId: channel === "convenience" ? storeVariant(line.id, line.packs?.[0]).cartKey : line.id,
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
