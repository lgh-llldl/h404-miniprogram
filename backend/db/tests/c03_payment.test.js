
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
process.env.H404_MOCK_SIGNING_KEY = process.env.H404_MOCK_SIGNING_KEY || crypto.randomUUID();
const { setup } = require("./payment_server");
const { createOrderPersistence, receiptFor } = require("../pg_orders");
const { createAdapter, guard, runReconciliation, redactCallback, persistCallbackAudit } = require("../payment");
const { signature } = require("../../mock/lib/commerce");
const { SESSION_MS } = require("../payment/callback_audit");

function rsaPair() {
  return crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
}
function writeKey(dir, name, key, type) {
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    type === "private"
      ? key.export({ format: "pem", type: "pkcs8" })
      : key.export({ format: "pem", type: "spki" }),
    { mode: 0o600 },
  );
  return file;
}
function alipayEnv(dir, merchant, platform, appId = "app20261227001") {
  return {
    H404_PAYMENT_PROVIDER: "alipay",
    H404_ALIPAY_APP_ID: appId,
    H404_ALIPAY_PRIVATE_KEY_PATH: writeKey(dir, "ali-merchant.pem", merchant.privateKey, "private"),
    H404_ALIPAY_PUBLIC_KEY_PATH: writeKey(dir, "ali-platform.pem", platform.publicKey, "public"),
    H404_LIVE_PAYMENT_ENABLED: "0",
  };
}
function signAlipay(params, privateKey) {
  const content = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== undefined && params[k] !== "")
    .sort()
    .map((k) => k + "=" + params[k])
    .join("&");
  return {
    ...params,
    sign_type: "RSA2",
    sign: crypto.sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64"),
  };
}

test("C03 微信小程序禁止支付宝与收银台跳转", async (t) => {
  const { api, path: orderPath } = await setup(t);
  for (const body of [
    { payChannel: "alipay_mock", clientContext: "wechat_miniprogram" },
    { payChannel: "alipay", clientContext: "wechat_miniprogram" },
    { payChannel: "wechat_mock", redirectUrl: "https://cashier.example/pay", clientContext: "wechat_miniprogram" },
    { payChannel: "wechat_mock", cashierUrl: "alipays://", clientContext: "wechat_miniprogram" },
  ]) {
    await api(orderPath + "/pay", body, "ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM");
  }
  await api(orderPath + "/pay", { payChannel: "alipay_mock" }, "ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM", false, {
    "x-client-context": "wechat_miniprogram",
  });
  assert.throws(
    () => guard({ payChannel: "alipay_mock", clientContext: "wechat_miniprogram" }),
    (e) => e.code === "ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM" && !/https?:/.test(e.message),
  );
});

test("C03 支付宝 RSA2 验签、时间窗重放、金额校验与直播发关闭", async (t) => {
  const dir = fs.mkdtempSync(path.join(__dirname, "ali-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const merchant = rsaPair();
  const platform = rsaPair();
  const env = alipayEnv(dir, merchant, platform);
  const adapter = createAdapter({ env });
  assert.equal(adapter.provider, "alipay");
  assert.equal(adapter.describeConfig().liveRequested, false);

  const base = {
    app_id: env.H404_ALIPAY_APP_ID,
    out_trade_no: "P20261227001",
    trade_no: "2026122722001000000001",
    total_amount: "12.34",
    trade_status: "TRADE_SUCCESS",
    notify_id: "notify-" + crypto.randomUUID(),
    notify_time: new Date().toISOString(),
  };
  const ok = signAlipay(base, platform.privateKey);
  const verified = await adapter.verifyCallback(ok, { paymentNo: base.out_trade_no, amountFen: 1234 });
  assert.equal(verified.result, "succeeded");
  assert.equal(verified.amountFen, 1234);
  assert.equal(verified.channel, "alipay_mock");

  const stale = signAlipay(
    { ...base, notify_id: "stale-1", notify_time: new Date(Date.now() - SESSION_MS - 1000).toISOString() },
    platform.privateKey,
  );
  await assert.rejects(adapter.verifyCallback(stale), { code: "INVALID_SIGNATURE" });

  const badSign = { ...ok, sign: Buffer.from("tampered-signature-value-xxxx").toString("base64") };
  await assert.rejects(adapter.verifyCallback(badSign), { code: "INVALID_SIGNATURE" });

  const wrongAmount = signAlipay({ ...base, notify_id: "amt-1", total_amount: "12.35" }, platform.privateKey);
  await assert.rejects(adapter.verifyCallback(wrongAmount, { paymentNo: base.out_trade_no, amountFen: 1234 }), {
    code: "PROVIDER_ORDER_MISMATCH",
  });

  for (const op of ["prepay", "queryOrder", "closeOrder", "queryRefund"]) {
    await assert.rejects(adapter[op]({ amountFen: 100, refundFen: 1, paymentNo: "x" }), (e) => {
      assert.equal(e.code, "LIVE_PAYMENT_DISABLED");
      assert.doesNotMatch(String(e.stack || e.message), /BEGIN |PRIVATE KEY|ali-merchant/);
      return true;
    });
  }
  await assert.rejects(adapter.refund({ amountFen: 100, refundFen: 1 }), { code: "LIVE_PAYMENT_DISABLED" });
  await assert.rejects(adapter.prepay({ payChannel: "alipay", clientContext: "wechat_miniprogram" }), {
    code: "ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM",
  });
});

test("C03 回调审计脱敏、callback_id 去重与时间窗外拒绝", async (t) => {
  const { db } = await setup(t);
  const raw = {
    paymentId: "pay_audit_1",
    amountFen: 100,
    signature: "a".repeat(64),
    timestamp: Date.now(),
    private_key: "-----BEGIN PRIVATE KEY-----\\nSECRET\\n-----END PRIVATE KEY-----",
    sign: "super-secret-sign",
    nested: { api_v3_key: "abc", ok: 1 },
  };
  const redacted = redactCallback(raw);
  assert.equal(redacted.signature, "[REDACTED]");
  assert.equal(redacted.sign, "[REDACTED]");
  assert.equal(redacted.private_key, "[REDACTED]");
  assert.equal(redacted.nested.api_v3_key, "[REDACTED]");
  assert.equal(redacted.nested.ok, 1);

  const first = await db.withTransaction((tx) =>
    persistCallbackAudit(tx, { provider: "mock", channel: "wechat_mock", paymentId: null, raw, result: "recorded" }),
  );
  assert.equal(first.duplicate, false);
  const second = await db.withTransaction((tx) =>
    persistCallbackAudit(tx, { provider: "mock", channel: "wechat_mock", raw, result: "recorded" }),
  );
  assert.equal(second.duplicate, true);
  assert.equal(second.digestMatch, true);
  assert.equal((await db.one("SELECT count(*)::int n FROM payment_callback_audits")).n, 1);
  const stored = await db.one("SELECT redacted_payload FROM payment_callback_audits WHERE id=$1", [first.id]);
  assert.equal(stored.redacted_payload.signature, "[REDACTED]");
  assert.doesNotMatch(JSON.stringify(stored.redacted_payload), /BEGIN PRIVATE KEY|super-secret-sign/);

  await assert.rejects(
    db.withTransaction((tx) =>
      persistCallbackAudit(tx, {
        provider: "mock",
        channel: "wechat_mock",
        raw: { ...raw, paymentId: "pay_audit_2", signature: "b".repeat(64), timestamp: Date.now() - SESSION_MS - 5 },
      }),
    ),
    { code: "INVALID_SIGNATURE" },
  );
});

test("C03 并发重复回调只履约一次且对账干净", async (t) => {
  const ctx = await setup(t);
  const order = await ctx.order(await ctx.quote(1, false));
  const pay = await ctx.prepare("/orders/" + order.orderId);
  const replies = await Promise.all(Array.from({ length: 8 }, () => ctx.callback(pay)));
  assert.equal(replies.filter((r) => !r.duplicated).length, 1);
  assert.equal((await ctx.db.one("SELECT count(*)::int n FROM payments WHERE status='succeeded'")).n, 1);
  assert.equal((await ctx.db.one("SELECT count(*)::int n FROM outbox_events WHERE event_type='payment.succeeded'")).n, 1);
  assert.ok((await ctx.db.one("SELECT count(*)::int n FROM payment_callback_audits")).n >= 1);
  const report = await runReconciliation(ctx.db);
  assert.equal(report.ok, true, JSON.stringify(report.findings));
});

test("E09 对账识别合并与普通支付多收一分", async t => {
  for (const combined of [true,false]) {
    const ctx = await setup(t);
    const order = await ctx.order(await ctx.quote(1,combined));
    const pay = await ctx.prepare("/orders/"+order.orderId);
    await ctx.callback(pay);
    assert.equal((await runReconciliation(ctx.db)).ok,true);
    await assert.rejects(ctx.db.query("UPDATE payments SET amount_fen=amount_fen+1 WHERE id=$1",[pay.paymentId]),{code:"P0001"});
    // Exercise drift through a read-only projection without disabling PG guards.
    const drift = { many(sql,params) {
      return ctx.db.many(`WITH payments AS (SELECT id,order_id,membership_purchase_id,status,
        amount_fen+1 AS amount_fen FROM payments) ` + sql,params);
    }};
    assert.ok((await runReconciliation(drift)).findings.some(f =>
      f.code==="ORDER_PAYMENT_MISMATCH" && f.payment_id===pay.paymentId));
  }
});

test("C03 关单后迟到支付挂起退款，金额不一致记入对账", async (t) => {
  const ctx = await setup(t);
  const ordered = await ctx.order(await ctx.quote(1, true));
  const pay = await ctx.prepare("/orders/" + ordered.orderId);
  const service = createOrderPersistence(ctx);
  await service.closeOrder(pay.paymentId);
  const late = await ctx.callback(pay);
  assert.equal(late.status, "refund_pending");
  assert.equal((await ctx.db.one("SELECT payment_status FROM orders")).payment_status, "closed");
  assert.equal((await ctx.db.one("SELECT count(*)::int n FROM memberships WHERE status='active'")).n, 0);
  assert.equal((await ctx.db.one("SELECT count(*)::int n FROM payment_reconciliations WHERE result='late'")).n, 1);
  const report = await runReconciliation(ctx.db);
  assert.equal(report.findings.filter((f) => f.code === "EXCEPTION_WITHOUT_REFUND").length, 0, JSON.stringify(report.findings));

  const unpaid = await ctx.order(await ctx.quote());
  const prep = await ctx.prepare("/orders/" + unpaid.orderId);
  const pending = await ctx.db.one("SELECT * FROM payments WHERE id=$1", [prep.paymentId]);
  const bad = receiptFor(pending, "succeeded");
  bad.amountFen = 1;
  bad.signature = signature(bad);
  await assert.rejects(service.callback(bad, "wechat_mock", crypto.randomUUID()), { code: "PAYMENT_AMOUNT_MISMATCH" });
  assert.ok((await ctx.db.one("SELECT count(*)::int n FROM payment_reconciliations WHERE result='amount_mismatch'")).n >= 1);
  const after = await runReconciliation(ctx.db);
  assert.ok(after.findings.some((f) => f.code === "AMOUNT_MISMATCH_RECONCILIATION"));
  assert.equal((await ctx.db.one("SELECT payment_status FROM orders WHERE id=$1", [unpaid.orderId])).payment_status, "unpaid");
});

test("C03 双业务月卡独立、合并支付整数分、未用可退与防重复开通", async (t) => {
  const { db, api, quote, order, prepare, callback, buy, remaining } = await setup(t);
  const hot = await buy("hot_food");
  assert.equal(hot.duplicated, false);
  const shop = await buy("convenience");
  assert.equal(shop.duplicated, false);
  assert.equal((await db.one("SELECT count(*)::int n FROM memberships WHERE status='active'")).n, 2);
  assert.equal((await remaining()), 5);

  // Cannot repurchase while active
  await api("/membership/purchases", { channel: "hot_food", agreed: true }, "MEMBER_ALREADY_ACTIVE");
  await api("/membership/purchases", { channel: "convenience", agreed: true }, "MEMBER_ALREADY_ACTIVE");

  // buyPass quote while active must fail
  await api(
    "/checkout/quote",
    {
      channel: "convenience",
      addressId: "addr_demo_001",
      items: [{ skuId: "shop-noodles::普通桶", quantity: 2 }],
      noodleQty: 1,
      buyPass: true,
      totalFen: 1,
      deliveryFeeFen: 99,
      remainingFreeNoodleUses: 999,
    },
    "MEMBER_ALREADY_ACTIVE",
  );

  // Unused refund path for hot pass (no consumption)
  const hotPurchase = await db.one(
    "SELECT id, price_fen FROM membership_purchases WHERE channel='hot_food' AND payment_status='paid' ORDER BY created_at DESC LIMIT 1",
  );
  const refund = await api("/membership/purchases/" + hotPurchase.id + "/refund", {});
  assert.ok(refund.refundId);
  assert.ok(["succeeded", "refund_pending", "pending", "pending_review"].includes(refund.status));

  const fen = await db.many("SELECT amount_fen FROM payments WHERE status='succeeded'");
  assert.ok(fen.every((r) => Number.isInteger(r.amount_fen) && r.amount_fen >= 0));
  const report = await runReconciliation(db);
  // After refund flows, membership status may change; runner should not invent orphan payments.
  assert.equal(report.findings.filter((f) => f.code === "ORPHAN_PAYMENT").length, 0, JSON.stringify(report.findings));
  assert.equal(report.findings.filter((f) => f.code === "NEGATIVE_AMOUNT").length, 0);
});

test("C03 PROD_LOCKED 与 LIVE_PAYMENT 双开关及错误脱敏", async (t) => {
  assert.throws(() => createAdapter({ env: { APP_ENV: "production" } }), /PROD_LOCKED/);
  assert.throws(() => createAdapter({ env: { NODE_ENV: "production" } }), /PROD_LOCKED/);
  // createAdapter(mock) may construct even if live flag is set; serverAdapter/simulationOnly must reject.
  assert.throws(
    () => {
      const prev = { ...process.env };
      try {
        process.env.H404_PAYMENT_PROVIDER = "mock";
        process.env.H404_LIVE_PAYMENT_ENABLED = "1";
        require("../payment").serverAdapter();
      } finally {
        for (const k of Object.keys(process.env)) {
          if (!(k in prev)) delete process.env[k];
          else process.env[k] = prev[k];
        }
      }
    },
    /INVALID_DEPLOY_CONFIG/,
  );
  // serverAdapter must stay mock-only
  process.env.H404_PAYMENT_PROVIDER = "mock";
  process.env.H404_LIVE_PAYMENT_ENABLED = "0";
  const { serverAdapter } = require("../payment");
  const mock = serverAdapter();
  assert.equal(mock.provider, "mock");

  const dir = fs.mkdtempSync(path.join(__dirname, "wx-c03-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const merchant = rsaPair();
  const platform = rsaPair();
  const secret = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(path.join(dir, "merchant"), merchant.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, "platform"), platform.publicKey.export({ format: "pem", type: "spki" }));
  const env = {
    H404_PAYMENT_PROVIDER: "wechat_v3",
    H404_WECHATPAY_NOTIFY_URL: "https://server.invalid/pay",
    H404_WECHATPAY_MCH_ID: "fake",
    H404_WECHATPAY_MCH_SERIAL_NO: "fakeSerial",
    H404_WECHATPAY_APP_ID: "fakeApp",
    H404_WECHATPAY_API_V3_KEY: secret,
    H404_WECHATPAY_PLATFORM_SERIAL_NO: "test",
    H404_WECHATPAY_PRIVATE_KEY_PATH: path.join(dir, "merchant"),
    H404_WECHATPAY_PLATFORM_CERT_PATH: path.join(dir, "platform"),
    H404_LIVE_PAYMENT_ENABLED: "0",
  };
  const wx = createAdapter({ env, db: { one: async () => ({ enabled: true }) }, transport: async () => assert.fail("no transport") });
  await assert.rejects(wx.prepay({ paymentNo: "x", amountFen: 1, openid: "o", description: "t" }), (e) => {
    assert.equal(e.code, "LIVE_PAYMENT_DISABLED");
    assert.doesNotMatch(String(e) + String(e.stack || ""), new RegExp(secret));
    assert.doesNotMatch(String(e.stack || ""), /PRIVATE KEY|wx-c03/);
    return true;
  });
});

test("C03 对账 runner 能检出订单已付但缺成功支付的漂移", async (t) => {
  const { db } = await setup(t);
  // Clean baseline
  assert.equal((await runReconciliation(db)).ok, true);
  // Force a drift row in a savepoint-like fashion: update an unpaid order to paid without payment.
  // Use a freshly created unpaid order.
  const ctx = await setup(t);
  const unpaid = await ctx.order(await ctx.quote());
  await ctx.db.query("UPDATE orders SET payment_status='paid', fulfillment_status='paid', updated_at=now(), version=version+1 WHERE id=$1", [
    unpaid.orderId,
  ]);
  const report = await runReconciliation(ctx.db);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((f) => f.code === "PAID_ORDER_WITHOUT_PAYMENT" && f.order_id === unpaid.orderId));
});

test("E09 PG cumulative refund projection: exact, one fen excess, repeated partial", async t => {
  const ctx = await setup(t);
  const order = await ctx.order(await ctx.quote());
  const pay = await ctx.prepare("/orders/"+order.orderId);
  await ctx.callback(pay);
  const {amount_fen:total}=await ctx.db.one("SELECT amount_fen FROM payments WHERE id=$1",[pay.paymentId]);
  assert.ok(total>2);
  // Read-only synthetic rows, using the actual settled payment as the comparator.
  for (const [parts,excess] of [[[2,total-2],0],[[2,total-1],1],[[2,total-2,2],2]]) {
    const projection={many(sql,params) {
      return ctx.db.many(`WITH refunds AS (
        SELECT i::text id,$2::text payment_id,n amount_fen,'succeeded'::text status
        FROM unnest($3::int[]) WITH ORDINALITY AS u(n,i)
      ) `+sql,[...params,pay.paymentId,parts]);
    }};
    const findings=(await runReconciliation(projection)).findings.filter(f=>f.code==="REFUND_EXCEEDS_PAYMENT");
    assert.equal(findings.length,excess?1:0);
    if (excess) assert.equal(Number(findings[0].refunded_fen),total+excess);
  }
  assert.equal((await runReconciliation(ctx.db)).ok,true);
});
