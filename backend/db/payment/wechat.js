"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const { fail } = require("../../mock/lib/quote");

function wechat(env, send) {
  function read(name, parse = (x) => x) {
    const key = "H404_WECHATPAY_" + name;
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
  const identifier = (x) => /^[a-zA-Z0-9_-]+$/.test(x) && x;
  const mchid = read("MCH_ID", identifier);
  const appid = read("APP_ID", identifier);
  const serial = read("MCH_SERIAL_NO", identifier);
  const secret = read("API_V3_KEY", (x) => Buffer.byteLength(x) === 32 && Buffer.from(x));
  function rsa(key) {
    return key.asymmetricKeyType === "rsa" && key.asymmetricKeyDetails.modulusLength >= 2048 && key;
  }
  const merchant = read("PRIVATE_KEY_PATH", (x) => rsa(crypto.createPrivateKey(fs.readFileSync(x))));
  let platformSerial;
  const platform = read("PLATFORM_CERT_PATH", (x) => {
    const pem = fs.readFileSync(x, "utf8");
    if (pem.includes("BEGIN CERTIFICATE")) {
      const cert = new crypto.X509Certificate(pem);
      platformSerial = cert.serialNumber;
      return rsa(cert.publicKey);
    }
    if (pem.includes("PRIVATE KEY")) return false;
    return rsa(crypto.createPublicKey(pem));
  });
  platformSerial ||= read("PLATFORM_SERIAL_NO", identifier);
  const now = () => String(Math.floor(Date.now() / 1000));
  const nonce = () => crypto.randomBytes(16).toString("hex");
  const sign = (message) => crypto.sign("RSA-SHA256", Buffer.from(message), merchant).toString("base64");
  function verifyResponse({ headers, body }) {
    try {
      const h = new Headers(headers);
      const t = h.get("Wechatpay-Timestamp"),
        n = h.get("Wechatpay-Nonce");
      if (
        typeof body === "string" &&
        n &&
        /^\d+$/.test(t) &&
        Math.abs(now() - t) <= 300 &&
        h.get("Wechatpay-Serial") === platformSerial &&
        crypto.verify(
          "RSA-SHA256",
          Buffer.from(t + "\n" + n + "\n" + body + "\n"),
          platform,
          Buffer.from(h.get("Wechatpay-Signature"), "base64"),
        )
      )
        return body ? JSON.parse(body) : {};
    } catch {}
    fail("INVALID_SIGNATURE", "微信支付验签失败", 403);
  }
  function checkOrder(data, expected) {
    if (
      data?.mchid !== mchid ||
      data.appid !== appid ||
      !data.out_trade_no ||
      data.amount?.currency !== "CNY" ||
      !Number.isSafeInteger(data.amount.total) ||
      data.amount.total < 0 ||
      (expected && (expected.paymentNo !== data.out_trade_no ||
        (expected.amountFen !== undefined && expected.amountFen !== data.amount.total)))
    )
      fail("PROVIDER_ORDER_MISMATCH", "微信交易信息不匹配", 409);
    return data;
  }
  function receipt(data, expected) {
    checkOrder(data, expected);
    const result = new Map([
      ["SUCCESS", "succeeded"],
      ["NOTPAY", "pending"],
      ["USERPAYING", "pending"],
      ["CLOSED", "cancelled"],
      ["REVOKED", "cancelled"],
      ["PAYERROR", "failed"],
    ]).get(data.trade_state);
    if (
      !result ||
      typeof data.out_trade_no !== "string" ||
      (result === "succeeded" && !(typeof data.transaction_id === "string" && data.transaction_id.trim()))
    )
      fail("PROVIDER_ORDER_MISMATCH", "微信交易状态或流水无效", 409);
    return {
      paymentNo: data.out_trade_no,
      channel: "wechat_mock",
      channelTradeNo: data.transaction_id,
      currency: data.amount.currency,
      amountFen: data.amount.total,
      result,
    };
  }
  async function verifyCallback(raw, expected) {
    const r = verifyResponse(raw)?.resource;
    let data;
    try {
      if (r.algorithm === "AEAD_AES_256_GCM") {
        const bytes = Buffer.from(r.ciphertext, "base64");
        const d = crypto.createDecipheriv("aes-256-gcm", secret, Buffer.from(r.nonce));
        d.setAAD(Buffer.from(r.associated_data || ""));
        d.setAuthTag(bytes.subarray(-16));
        data = JSON.parse(Buffer.concat([d.update(bytes.subarray(0, -16)), d.final()]).toString());
      }
    } catch {}
    if (data) return receipt(data, expected);
    fail("INVALID_RESOURCE", "微信支付解密失败", 403);
  }
  function buildRequest(method, path, data) {
    const body = data ? JSON.stringify(data) : "";
    const t = now(),
      n = nonce();
    const sig = sign([method, path, t, n, body, ""].join("\n"));
    return {
      method,
      path,
      body,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${mchid}",nonce_str="${n}",timestamp="${t}",serial_no="${serial}",signature="${sig}"`,
      },
    };
  }
  function paymentParams(prepayId) {
    if (!/^[\w-]+$/.test(prepayId || "")) fail("PROVIDER_REJECTED", "预支付参数无效", 502);
    const timeStamp = now(),
      nonceStr = nonce(),
      pkg = "prepay_id=" + prepayId;
    return {
      timeStamp,
      nonceStr,
      package: pkg,
      signType: "RSA",
      paySign: sign([appid, timeStamp, nonceStr, pkg, ""].join("\n")),
    };
  }
  const notifyUrl = read("NOTIFY_URL", value => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash && url.href;
  });
  const path = (p) => "/v3/pay/transactions/out-trade-no/" + encodeURIComponent(p.paymentNo);
  const builders = {
    prepay: (p) =>
      buildRequest("POST", "/v3/pay/transactions/jsapi", {
        appid,
        mchid,
        description: p.description,
        out_trade_no: p.paymentNo,
        notify_url: notifyUrl,
        amount: { total: p.amountFen, currency: "CNY" },
        payer: { openid: p.openid },
      }),
    queryOrder: (p) => buildRequest("GET", path(p) + "?mchid=" + mchid),
    closeOrder: (p) => buildRequest("POST", path(p) + "/close", { mchid }),
    refund: (p) =>
      buildRequest("POST", "/v3/refund/domestic/refunds", {
        transaction_id: p.channelTradeNo,
        out_refund_no: p.refundNo,
        amount: { refund: p.refundFen, total: p.amountFen, currency: "CNY" },
      }),
    queryRefund: (p) => buildRequest("GET", "/v3/refund/domestic/refunds/" + encodeURIComponent(p.refundNo)),
  };
  async function call(op, p) {
    if (op === "refund") require("./shared").guardRefund(p);
    if ((op === "refund" || op === "queryRefund") && !p.channelTradeNo?.trim())
      fail("PROVIDER_REFUND_MISMATCH", "退款交易号缺失", 409);
    const response = await send(builders[op](p), op === "queryRefund", p.sendClaim);
    const data = verifyResponse(response);
    if (op === "queryRefund" && response.status === 404) {
      if (data?.code === "RESOURCE_NOT_EXISTS") return { status: "not_found" };
      fail("PROVIDER_REJECTED", "退款查询失败", 502);
    }
    if (op === "queryOrder") return receipt(data, { paymentNo: p.paymentNo });
    if (op === "closeOrder") {
      if (response.status !== 204 || response.body !== "") fail("PROVIDER_REJECTED", "关单响应异常", 502);
      return { ...p, result: "cancelled" };
    }
    if (op === "refund" || op === "queryRefund") {
      const status = new Map([
        ["SUCCESS", "succeeded"],
        ["PROCESSING", "processing"],
        ["CLOSED", "closed"],
        ["ABNORMAL", "abnormal"],
      ]).get(data.status);
      if (
        !status ||
        data.out_trade_no !== p.paymentNo ||
        data.transaction_id !== p.channelTradeNo ||
        data.out_refund_no !== p.refundNo ||
        data.amount?.refund !== p.refundFen ||
        (data.amount.total != null && data.amount.total !== p.amountFen) ||
        (data.amount.currency != null && data.amount.currency !== "CNY") ||
        typeof data.refund_id !== "string" ||
        !data.refund_id.trim()
      )
        fail("PROVIDER_REFUND_MISMATCH", "微信退款响应不匹配", 409);
      return {
        paymentNo: data.out_trade_no,
        channelTradeNo: data.transaction_id,
        refundNo: data.out_refund_no,
        channelRefundNo: data.refund_id,
        channel: "wechat_mock",
        amountFen: data.amount.refund,
        status,
      };
    }
    return op === "prepay" ? paymentParams(data.prepay_id) : data;
  }
  return {
    appid,
    builders,
    paymentParams,
    verifyResponse,
    verifyCallback,
    ...Object.fromEntries(Object.keys(builders).map((op) => [op, (p) => call(op, p)])),
  };
}
module.exports = { wechat };
