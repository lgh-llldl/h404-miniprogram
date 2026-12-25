"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
process.env.H404_MOCK_SIGNING_KEY = crypto.randomUUID();
const { setup } = require("./payment_server");
const { createOrderPersistence, receiptFor } = require("../pg_orders");
const { createAdapter } = require("../payment");
const { signature } = require("../../mock/lib/commerce");

async function intent(t, combined = false) {
  const ctx = await setup(t);
  const order = await ctx.order(await ctx.quote(1, combined));
  const path = "/orders/" + order.orderId;
  const pay = await ctx.prepare(path);
  const row = await ctx.db.one("SELECT * FROM payments WHERE id=$1", [pay.paymentId]);
  return { ...ctx, path, pay, row, service: createOrderPersistence(ctx) };
}

test("A04 商品、独立会员、合购，重复回调只发一次权益和事件", async (t) => {
  const { db, pay, callback, quote, order, prepare, buy, remaining } = await intent(t);
  await callback(pay);
  assert.equal((await callback(pay)).duplicated, true);
  const standalone = await buy("hot_food");
  assert.equal((await callback(standalone)).duplicated, true);
  const combined = await order(await quote(1, true));
  const p = await prepare("/orders/" + combined.orderId);
  const replies = await Promise.all(Array.from({ length: 6 }, () => callback(p)));
  assert.equal(replies.filter((r) => !r.duplicated).length, 1);
  assert.equal((await callback(p)).duplicated, true);
  assert.equal(await remaining(), 4);
  for (const [table, condition, n] of [
    ["payments", "status='succeeded'", 3],
    ["orders", "payment_status='paid'", 2],
    ["memberships", "status='active'", 2],
    ["outbox_events", "event_type='payment.succeeded'", 3],
    ["entitlement_ledger", "action='grant'", 1],
  ])
    assert.equal((await db.one(`SELECT count(*)::int n FROM ${table} WHERE ${condition}`)).n, n, table);
});

test("A04 关单、迟到、失败、取消、库存释放", async (t) => {
  const { db, pay, callback, service, order, quote, prepare } = await intent(t, true);
  await service.closeOrder(pay.paymentId);
  assert.equal((await db.one("SELECT status FROM payments")).status, "closed");
  assert.equal((await db.one("SELECT payment_status FROM membership_purchases")).payment_status, "closed");
  assert.equal((await callback(pay)).status, "refund_pending");
  for (const outcome of ["fail", "cancel"]) {
    const o = await order(await quote());
    await callback(await prepare("/orders/" + o.orderId), outcome);
  }
  assert.equal((await db.many("SELECT id FROM inventory_reservations WHERE status='released'")).length, 3);
});

test("A04 HMAC、未知单、金额异常、主动查询补单和对账", async (t) => {
  const { db, api, service, row } = await intent(t);
  const r = receiptFor(row, "succeeded");
  const hook = "/webhooks/wechatpay";
  await api(hook, { ...r, amountFen: 1 }, "INVALID_SIGNATURE");
  const wrong = { ...r, amountFen: 1 };
  await api(hook, { ...wrong, signature: signature(wrong) }, "PAYMENT_AMOUNT_MISMATCH");
  await api(hook, receiptFor({ ...row, id: "unknown" }, "succeeded"), "NOT_FOUND");
  assert.equal((await db.one("SELECT result FROM payment_reconciliations")).result, "amount_mismatch");
  assert.equal((await db.one("SELECT payment_status FROM orders")).payment_status, "unpaid");
  assert.equal(await service.reconcile("unknown", r), "missing_local");
  assert.deepEqual(await service.queryOrder(row.id, r), { result: "pending", status: "succeeded" });
  assert.equal((await service.queryOrder(row.id)).result, "matched");
  assert.equal(await service.reconcile(row.id, null), "missing_provider");
});

test("A04 原路退款、金额上限、防重、SIGKILL 恢复", async (t) => {
  const { db, path, pay, callback, restart, api, service, row } = await intent(t);
  await callback(pay);
  await service.queryOrder(row.id);
  const refund = await api(path + "/cancel", { amountFen: 1 });
  assert.equal(refund.amountFen, pay.amountFen);
  assert.equal(refund.status, "pending_review");
  assert.equal(
    (await api("/admin/refunds/" + refund.refundId + "/approve", { reason: "未制作" }, "OK", true)).status,
    "succeeded",
  );
  await restart();
  assert.equal((await api(path + "/refund", { refundFen: 1 })).refundId, refund.refundId);
  assert.equal((await api(path)).paymentStatus, "refunded");
  assert.equal(
    (
      await db.many(`SELECT r.id FROM refunds r JOIN payments p ON p.id=r.payment_id AND p.channel=r.channel
    JOIN refund_reconciliations rr ON rr.refund_id=r.id JOIN payment_reconciliations pr ON pr.payment_id=p.id
    WHERE r.status='succeeded' AND rr.result='matched' AND pr.result='matched'`)
    ).length,
    1,
  );
  assert.equal(await service.reconcile(refund.refundId, { amountFen: 1 }, true), "amount_mismatch");
  await assert.rejects(createAdapter().refund({ amountFen: 100, refundedFen: 90, refundFen: 11 }), {
    code: "REFUND_AMOUNT_INVALID",
  });
});

test("A04 配置、支付宝隔离、PG 断连显式失败", async (t) => {
  assert.equal(createAdapter({ env: {} }).provider, "mock");
  for (const provider of ["wechat_v3", "alipay", "invalid"])
    assert.throws(() => createAdapter({ env: { H404_PAYMENT_PROVIDER: provider } }), {
      code: "INVALID_PAYMENT_CONFIG",
    });
  const ali = createAdapter({ env: { H404_PAYMENT_PROVIDER: "alipay", H404_ALIPAY_APP_ID: "fake" } });
  await assert.rejects(ali.prepay({}), { code: "LIVE_PAYMENT_DISABLED" });
  await assert.rejects(ali.refund({ amountFen: 10, refundFen: 11 }), { code: "REFUND_AMOUNT_INVALID" });
  const { api, path, service, pool, row, order, quote } = await intent(t);
  for (const payChannel of ["alipay_mock", "alipay", "alipay_live"])
    await api(
      path + "/pay",
      { payChannel, clientContext: "wechat_miniprogram" },
      "ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM",
    );
  for (const body of [{ payChannel: "alipay_mock" }, { redirectUrl: "x" }, { cashierUrl: "x" }])
    await api(path + "/pay", body, "ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM", false, {
      "x-client-context": "wechat_miniprogram",
    });
  await api("/webhooks/wechatpay", receiptFor(row, "succeeded"));
  const unpaid = await order(await quote());
  await pool.query("ALTER TABLE payments RENAME TO unavailable_payments");
  await api("/orders/" + unpaid.orderId + "/pay", { payChannel: "wechat_mock" }, "INTERNAL");
  await api("/webhooks/wechatpay", receiptFor(row, "succeeded"), "INTERNAL");
  await api(path + "/refund", { amountFen: 1 }, "INTERNAL");
  await assert.rejects(service.queryOrder(row.id), { code: "42P01" });
  assert.throws(() => createOrderPersistence({}), /PG_ORDER_DB_REQUIRED/);
});

test("A04 微信 v3 离线签名、验签解密、双开关和传输异常", async (t) => {
  const { db } = await require("./isolated").isolated(t);
  const dir = fs.mkdtempSync(__dirname + "/wx-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pair = () => crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const merchant = pair(),
    platform = pair();
  const secret = crypto.randomBytes(16).toString("hex");
  const env = {
    H404_PAYMENT_PROVIDER: "wechat_v3",
    H404_WECHATPAY_NOTIFY_URL: "https://server.invalid/pay",
    H404_WECHATPAY_MCH_ID: "fake",
    H404_WECHATPAY_MCH_SERIAL_NO: "fakeSerial",
    H404_WECHATPAY_APP_ID: "fakeApp",
    H404_WECHATPAY_API_V3_KEY: secret,
    H404_WECHATPAY_PLATFORM_SERIAL_NO: "test",
    H404_WECHATPAY_PRIVATE_KEY_PATH: dir + "/merchant",
    H404_WECHATPAY_PLATFORM_CERT_PATH: dir + "/platform",
  };
  const safe = (e) => !String(e).includes(secret) && !String(e).includes(dir);
  assert.throws(
    () => createAdapter({ env }),
    (e) => safe(e) && e.message.endsWith("PRIVATE_KEY_PATH"),
  );
  fs.writeFileSync(dir + "/merchant", merchant.privateKey.export({ format: "pem", type: "pkcs8" }), {
    mode: 0o600,
  });
  fs.writeFileSync(dir + "/platform", platform.publicKey.export({ format: "pem", type: "spki" }));
  assert.throws(
    () => createAdapter({ env: { ...env, H404_WECHATPAY_API_V3_KEY: secret + "x" } }),
    (e) => safe(e) && e.message.endsWith("API_V3_KEY"),
  );
  const gate = { one: async () => ({ enabled: true }) };
  const wx = createAdapter({ env, db: gate, transport: async () => assert.fail() });
  assert.ok(safe(JSON.stringify(wx.describeConfig())));
  const p = {
    paymentNo: "test",
    amountFen: 100,
    refundFen: 50,
    refundNo: "r",
    channelTradeNo: "tx",
    openid: "fake",
    description: "测试",
    notifyUrl: "https://example.invalid",
  };
  assert.throws(() => createAdapter({ env: { ...env, H404_WECHATPAY_NOTIFY_URL: "http://bad.invalid" } }),
    { code: "INVALID_PAYMENT_CONFIG" });
  const req = wx.builders.prepay(p);
  assert.equal(JSON.parse(req.body).notify_url, env.H404_WECHATPAY_NOTIFY_URL);
  const auth = Object.fromEntries(
    [...req.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map((m) => m.slice(1)),
  );
  const verify = (parts, sig) =>
    crypto.verify(
      "RSA-SHA256",
      Buffer.from([...parts, ""].join("\n")),
      merchant.publicKey,
      Buffer.from(sig, "base64"),
    );
  assert.ok(
    verify(["POST", "/v3/pay/transactions/jsapi", auth.timestamp, auth.nonce_str, req.body], auth.signature),
  );
  const params = wx.paymentParams("test");
  assert.ok(verify(["fakeApp", params.timeStamp, params.nonceStr, "prepay_id=test"], params.paySign));
  for (const op of ["prepay", "queryOrder", "closeOrder", "refund", "queryRefund"])
    await assert.rejects(wx[op](p), { code: "LIVE_PAYMENT_DISABLED" });
  env.H404_LIVE_PAYMENT_ENABLED = "1";
  await assert.rejects(createAdapter({ env, db, transport: async () => assert.fail() }).prepay(p), {
    code: "LIVE_PAYMENT_DISABLED",
  });
  const plain = {
    mchid: "fake",
    appid: "fakeApp",
    amount: { total: 100, currency: "CNY" },
    out_trade_no: "test",
    trade_state: "SUCCESS",
    transaction_id: "tx",
  };
  function encrypt(value) {
    const nonce = crypto.randomBytes(6).toString("hex");
    const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(secret), Buffer.from(nonce));
    cipher.setAAD(Buffer.from("transaction"));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64");
    return { resource: { algorithm: "AEAD_AES_256_GCM", nonce, associated_data: "transaction", ciphertext } };
  }
  function signed(data, age = 0, serial = "test") {
    const nonce = "nonce",
      body = data === null ? "" : JSON.stringify(data),
      ts = String(Math.floor(Date.now() / 1000) - age);
    const sig = crypto.sign("RSA-SHA256", Buffer.from([ts, nonce, body, ""].join("\n")), platform.privateKey);
    return {
      status: 200,
      body,
      headers: {
        "Wechatpay-Timestamp": ts,
        "Wechatpay-Nonce": nonce,
        "Wechatpay-Serial": serial,
        "Wechatpay-Signature": sig.toString("base64"),
      },
    };
  }
  const data = encrypt(plain);
  const verified = await wx.verifyCallback(signed(data), p);
  assert.equal(verified.result, "succeeded");
  await assert.rejects(wx.verifyCallback(signed(data), { ...p, amountFen: 1 }), {
    code: "PROVIDER_ORDER_MISMATCH",
  });
  for (const raw of [signed(data, 301), signed(data, 0, "wrong"), { ...signed(data), body: "{}" }])
    await assert.rejects(wx.verifyCallback(raw), { code: "INVALID_SIGNATURE" });
  await assert.rejects(wx.verifyCallback(signed({ resource: { ...data.resource, nonce: "000000000000" } })), {
    code: "INVALID_RESOURCE",
  });
  assert.throws(() => createAdapter({ env: { ...env, H404_WECHATPAY_REFUND_LEASE_MS: "10000" } }),
    { code: "INVALID_PAYMENT_CONFIG" });
  assert.throws(() => createAdapter({ env: { ...env, H404_WECHATPAY_REFUND_LEASE_MS: "15000" } }),
    { code: "INVALID_PAYMENT_CONFIG" });
  const fake = (transport) => createAdapter({ env, db: gate, transport });
  assert.deepEqual(await fake(() => signed(plain)).queryOrder(p), verified);
  for (const [code, transport] of [
    [
      "PROVIDER_TIMEOUT",
      () => {
        throw Object.assign(new Error(secret), { code: "ETIMEDOUT" });
      },
    ],
    [
      "PROVIDER_NETWORK_ERROR",
      () => {
        throw new Error(secret);
      },
    ],
    ["PROVIDER_REJECTED", () => ({ status: 400, body: secret })],
  ])
    await assert.rejects(fake(transport).queryOrder(p), (e) => safe(e) && e.code === code);

  await t.test("退款上限在传输前检查，拒绝不一致的渠道响应", async () => {
    let calls = 0;
    const adapter = fake(() => {
      calls++;
    });
    for (const refundFen of [51, 0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1])
      await assert.rejects(adapter.refund({ ...p, refundedFen: 50, refundFen }), {
        code: "REFUND_AMOUNT_INVALID",
      });
    assert.equal(calls, 0);
    const absent = signed({ code: "RESOURCE_NOT_EXISTS" });
    for (const [response, code] of [
      [{ ...absent, status: 500 }, "PROVIDER_REJECTED"],
      [{ ...signed({ code: "OTHER" }), status: 404 }, "PROVIDER_REJECTED"],
      [{ ...absent, status: 404, body: absent.body + " " }, "INVALID_SIGNATURE"],
    ]) await assert.rejects(fake(() => response).queryRefund(p), { code });
    const reply = {
      out_trade_no: "test",
      out_refund_no: "r",
      transaction_id: "tx",
      refund_id: "id",
      status: "SUCCESS",
      amount: { refund: 50 },
    };
    for (const diff of [
      { out_trade_no: "other" },
      { out_refund_no: "other" },
      { amount: { refund: 49 } },
      { status: "UNKNOWN" },
    ])
      await assert.rejects(fake(() => signed({ ...reply, ...diff })).refund(p), {
        code: "PROVIDER_REFUND_MISMATCH",
      });
    await assert.rejects(fake(() => signed({})).prepay(p), { code: "PROVIDER_REJECTED" });
    await assert.rejects(fake(() => signed({})).closeOrder(p), { code: "PROVIDER_REJECTED" });
  });

  for (const [kind, refundStatus] of [
    ["shortLease", "SUCCESS"], ["gateDelay", "SUCCESS"], ["exceptionGateDelay", "SUCCESS"],
    ["lease", "SUCCESS"], ["exceptionLease", "SUCCESS"], ["mockReplay"], ["wechatReplay"],
    ["crash", "SUCCESS"], ["exceptionCrash", "SUCCESS"], ["missingTrade"],
    ["order", "PROCESSING"],
    ["pass", "ABNORMAL"],
    ["combined", "SUCCESS"],
    ["rollback", "SUCCESS"],
    ["timeout", "SUCCESS"],
    ["admin", "PROCESSING"],
    ["close", "SUCCESS"],
    ["duplicate", "PROCESSING"],
    ["exceptionTimeout", "SUCCESS"],
    ["exceptionClosed", "CLOSED"],
    ["exceptionAbnormal", "ABNORMAL"],
    ["expiry", "PROCESSING"],
    ["gateCancel"], ["pauseCancel"], ["pauseExpiry"], ["pauseSuccess"], ["pauseSame"],
  ]) {
    await t.test("微信离线 PG " + kind, async (t) => {
      const { db, api, order, quote } = await setup(t);
      const userId = "usr_customer_demo";
      const target =
        ["shortLease", "gateDelay", "lease", "crash", "missingTrade", "pass", "rollback", "timeout", "admin", "duplicate", "expiry", "pauseSuccess"].includes(kind)
          ? await api("/membership/purchases", { channel: "convenience", agreed: true })
          : await order(await quote(1, kind === "combined"));
      let trade;
      const refunds = [], attempts = [];
      const expireClaim = () => db.query("UPDATE refunds SET updated_at=clock_timestamp()-interval '2 minutes'");
      async function checkLease() {
        const no = await started.promise;
        const { id } = await db.one("SELECT id FROM refunds WHERE refund_no=$1", [no]);
        try {
          assert.equal((await createOrderPersistence({ db, adapter }).syncRefund(id)).status, "refund_pending");
          assert.deepEqual(queries, [no]);
          assert.deepEqual(attempts, [no]);
        } finally {
          resume.resolve();
        }
      }
      const closed = new Set();
      const acceptedTotal = () => refunds.filter(x => !closed.has(x.out_refund_no) && (kind !== "duplicate" || x.transaction_id === plain.transaction_id))
        .reduce((sum, r) => sum + r.amount.refund, 0);
      let wrongTrade = false, frozen, snapshot;
      let queryStatus = "SUCCESS";
      const queries = [], prepays = [];
      const started = Promise.withResolvers(), resume = Promise.withResolvers();
      let active = 0, peak = 0;
      const postStarted = Promise.withResolvers(), finishPost = Promise.withResolvers();
      async function delayedTakeover(send) {
        const originalGate = gate.one;
        gate.one = async () => {
          gate.one = originalGate;
          started.resolve();
          await resume.promise;
          return { enabled: true };
        };
        const stale = assert.rejects(send(), { code: "ORDER_STATE_CONFLICT" });
        await started.promise;
        const { id, refund_no } = await db.one("SELECT * FROM refunds");
        await expireClaim();
        const takeover = createOrderPersistence({ db, adapter }).syncRefund(id);
        await postStarted.promise;
        resume.resolve();
        try {
          await stale;
          assert.deepEqual(queries, [refund_no]);
          assert.deepEqual(attempts, [refund_no]);
          assert.equal(peak, 1);
        } finally {
          finishPost.resolve();
        }
        assert.equal((await takeover).status, "succeeded");
        assert.equal(refunds.length, 1);
      }
      const adapter = fake(async (req) => {
        const body = req.body && JSON.parse(req.body);
        if (req.path.endsWith("/jsapi")) {
          prepays.push(body);
          if (kind === "timeout" && prepays.length === 1) throw Object.assign(new Error(), { code: "ETIMEDOUT" });
          trade = { ...plain, out_trade_no: body.out_trade_no, amount: body.amount };
          if (kind.startsWith("pause")) {
            started.resolve();
            await resume.promise;
          }
          return signed({ prepay_id: "test" });
        }
        if (req.path.endsWith("/close")) return { ...signed(null), status: 204 };
        if (req.method === "GET" && req.path.includes("/refund/")) {
          queries.push(req.path.split("/").pop());
          const original = refunds.find(x => x.out_refund_no === queries.at(-1));
          if (!original) return { ...signed({ code: "RESOURCE_NOT_EXISTS" }), status: 404 };
          if (wrongTrade) return signed({ ...original, out_trade_no: trade.out_trade_no,
            transaction_id: "second", refund_id: "wx-" + original.out_refund_no, status: "SUCCESS" });
          if (queryStatus === "CLOSED") closed.add(original.out_refund_no);
          return signed({ out_trade_no: trade.out_trade_no, ...original, refund_id: "wx-" + original.out_refund_no, status: queryStatus });
        }
        if (req.method === "GET") return signed(trade);
        assert.equal(db.inTransaction(), false);
        attempts.push(body.out_refund_no);
        if (kind.endsWith("Delay")) {
          peak = Math.max(peak, ++active);
          postStarted.resolve();
          if (attempts.length === 1) await finishPost.promise;
          active--;
        }
        if (["lease", "exceptionLease"].includes(kind) && attempts.length === 1) {
          started.resolve(body.out_refund_no);
          await resume.promise;
          if (kind === "lease") throw Object.assign(new Error(), { code: "ETIMEDOUT" });
        }
        refunds.push(body);
        if (kind === "exceptionTimeout") throw Object.assign(new Error(), { code: "ETIMEDOUT" });
        if (kind === "timeout") throw Object.assign(new Error(), { code: "ETIMEDOUT" });
        if (wrongTrade) frozen = await snapshot();
        return signed({ ...body, out_trade_no: trade.out_trade_no,
          transaction_id: wrongTrade ? "second" : body.transaction_id,
          refund_id: "wx-" + body.out_refund_no,
          status: kind === "exceptionClosed" && refunds.length > 1 ? "SUCCESS" : refundStatus });
      });
      const providerRefund = adapter.refund;
      adapter.refund = async (input) => {
        assert.equal(
          input.refundedFen,
          acceptedTotal(),
        );
        if (["crash", "exceptionCrash"].includes(kind) && !queries.length) {
          const intent = await db.one("SELECT version,refund_no FROM refunds");
          assert.equal(intent.version, 2);
          assert.equal(intent.refund_no, input.refundNo);
          throw new Error("before POST");
        }
        return providerRefund(input);
      };
      const service = createOrderPersistence({ db, adapter });
      const uuid = crypto.randomUUID;
      const input = {
          userId,
          orderId: target.orderId,
          purchaseId: target.purchaseId,
          idempotencyKey: uuid(),
          requestId: uuid(),
          requestHash: "a".repeat(64),
          payChannel: "wechat_mock",
          description: p.description,
          notifyUrl: p.notifyUrl,
          openid: p.openid,
      };
      await assert.rejects(db.withTransaction(() => service.preparePayment(input)), { code: "ORDER_STATE_CONFLICT" });
      await assert.rejects(service.preparePayment(input), { code: "VALIDATION_ERROR" });
      await db.query("INSERT INTO user_wechat_identities(id,user_id,app_id,openid) VALUES($1,$2,$3,$4)",
        [uuid(), userId, env.H404_WECHATPAY_APP_ID, p.openid]);
      await assert.rejects(service.preparePayment({ ...input, openid: "other" }), { code: "VALIDATION_ERROR" });
      delete input.openid;
      const mockService = createOrderPersistence({ db });
      if (kind === "gateCancel") {
        const original = gate.one;
        gate.one = async () => {
          gate.one = original;
          started.resolve();
          await resume.promise;
          return { enabled: true };
        };
        const pending = service.preparePayment(input);
        await started.promise;
        await service.operation({ userId, requestId: uuid() }, "refund", userId, target.orderId, false, true, "取消");
        resume.resolve();
        await assert.rejects(pending, { code: "ORDER_STATE_CONFLICT" });
        assert.equal(prepays.length, 0);
        return;
      }
      if (kind.endsWith("Replay")) {
        const [first, other] = kind === "mockReplay" ? [mockService, service] : [service, mockService];
        const original = await first.preparePayment(input);
        await assert.rejects(other.preparePayment(input), { code: "ORDER_STATE_CONFLICT" });
        assert.deepEqual((await first.preparePayment(input)).body, original.body);
        return;
      }
      async function rejectWrongTrades(rid, wrong) {
        const r = await db.one("SELECT * FROM refunds WHERE id=$1", [rid]);
        const count = async () => (await db.many("SELECT id FROM refund_reconciliations WHERE refund_id=$1 AND result='matched'", [rid])).length;
        const before = await count();
        for (const channelTradeNo of [wrong, undefined]) {
          assert.equal(await service.reconcile(rid, { paymentNo: trade.out_trade_no, channelTradeNo,
            refundNo: r.refund_no, channelRefundNo: r.channel_refund_no, channel: r.channel,
            amountFen: r.amount_fen, status: "succeeded" }, true), "failed");
        }
        assert.equal(await count(), before);
        await assert.rejects(mockService.syncRefund(rid), { code: "ORDER_STATE_CONFLICT" });
      }
      if (kind === "timeout") {
        await assert.rejects(db.withTransaction(() => service.preparePayment(input)), { code: "ORDER_STATE_CONFLICT" });
      await assert.rejects(service.preparePayment(input), { code: "PROVIDER_TIMEOUT" });
        assert.equal((await db.one("SELECT payment_no FROM payments WHERE status='pending'")).payment_no, prepays[0].out_trade_no);
      }
      if (kind.startsWith("pause")) {
        const pending = service.preparePayment(input);
        await started.promise;
        if (kind === "pauseSame") {
          await assert.rejects(createOrderPersistence({ db, adapter }).preparePayment(input), { code: "PAYMENT_PENDING" });
          resume.resolve();
          const first = await pending;
          assert.deepEqual((await service.preparePayment(input)).body, first.body);
          assert.equal(prepays.length, 1);
          return;
        }
        if (kind === "pauseCancel")
          await service.operation({ userId, requestId: uuid() }, "refund", userId, target.orderId, false, true, "取消");
        if (kind === "pauseExpiry")
          await db.query("UPDATE quotes SET expires_at=now()-interval '1 second'");
        if (kind === "pauseSuccess")
          await service.callback(signed(encrypt(trade)), "wechat_mock", uuid());
        resume.resolve();
        await assert.rejects(pending, { code: "ORDER_STATE_CONFLICT" });
        assert.equal((await db.one("SELECT status FROM payments")).status, kind === "pauseSuccess" ? "succeeded" : "closed");
        assert.equal((await db.one("SELECT response_body FROM idempotency_keys WHERE idempotency_key=$1", [input.idempotencyKey])).response_body, null);
        return;
      }
      const pay = (await service.preparePayment(input)).body.data;
      assert.equal(new Set(prepays.map(x => x.out_trade_no)).size, 1);
      assert.equal(prepays[0].payer.openid, p.openid);
      assert.equal(prepays[0].notify_url, env.H404_WECHATPAY_NOTIFY_URL);
      assert.equal(pay.package, "prepay_id=test");
      assert.equal(pay.amountFen, trade.amount.total);
      const callback = (value) => service.callback(signed(encrypt(value)), "wechat_mock", uuid());
      if (kind === "close" || kind.startsWith("exception") || kind === "duplicate") {
        if (kind === "duplicate") {
          assert.equal((await callback(trade)).body.data.status, "succeeded");
          trade = { ...trade, transaction_id: "second" };
        } else {
          assert.equal((await service.closeOrder(pay.paymentId)).body.data.status, "closed");
        }
        snapshot = () => db.one(`SELECT (SELECT jsonb_agg(o) FROM orders o) orders,
          (SELECT jsonb_agg(p) FROM payments p) payments,
          (SELECT jsonb_agg(b) FROM membership_purchases b) purchases,
          (SELECT jsonb_agg(m) FROM memberships m) memberships,
          (SELECT jsonb_agg(l) FROM entitlement_ledger l) ledger`);
        const before = await snapshot();
        const receipt = (await callback(trade)).body.data;
        assert.equal(receipt.status, "refund_pending");
        assert.equal((await callback(trade)).body.data.refundId, receipt.refundId);
        let rid = receipt.refundId;
        const sync = () => service.syncRefund(rid);
        if (kind === "exceptionGateDelay") await delayedTakeover(sync);
        if (kind === "exceptionLease") {
          const sending = sync();
          await checkLease();
          assert.equal((await sending).status, "succeeded");
        }
        if (kind === "exceptionCrash") {
          await assert.rejects(sync(), /before POST/);
          assert.equal(refunds.length, 0);
          await expireClaim();
          assert.equal((await createOrderPersistence({ db, adapter }).syncRefund(rid)).status, "succeeded");
          assert.deepEqual(queries, [refunds[0].out_refund_no]);
        } else if (kind === "exceptionTimeout") {
          await assert.rejects(sync(), { code: "PROVIDER_TIMEOUT" });
          assert.equal((await createOrderPersistence({ db, adapter }).syncRefund(rid)).status, "succeeded");
          assert.deepEqual(queries, [refunds[0].out_refund_no]);
        } else if (kind === "exceptionClosed") {
          assert.equal((await sync()).status, "failed");
          assert.equal((await sync()).status, "failed");
          const replay = (await callback(trade)).body.data;
          assert.equal(replay.status, "failed");
          assert.equal(replay.refundId, rid);
          closed.add(refunds[0].out_refund_no);
          const next = await service.retryExceptionRefund(rid);
          assert.equal(next.status, "succeeded");
          assert.deepEqual(await service.retryExceptionRefund(rid), next);
          assert.notEqual(refunds[0].out_refund_no, refunds[1].out_refund_no);
          rid = next.refundId;
        } else if (kind === "exceptionAbnormal" || kind === "duplicate") {
          assert.equal((await sync()).status, "refund_pending");
          if (kind === "exceptionAbnormal")
            assert.equal((await db.one("SELECT business_id FROM audit_logs WHERE action='refund.abnormal'")).business_id, rid);
        }
        assert.equal((await sync()).status, "succeeded");
        assert.equal((await sync()).status, "succeeded");
        const terminal = (await callback(trade)).body.data;
        assert.equal(terminal.status, "succeeded");
        assert.equal(terminal.refundId, rid);
        assert.equal(terminal.duplicated, true);
        assert.equal(refunds.length, kind === "exceptionClosed" ? 2 : 1);
        assert.ok(refunds.every(x => x.transaction_id === trade.transaction_id && !x.out_trade_no && x.amount.refund === pay.amountFen));
        assert.deepEqual(await snapshot(), before);
        assert.equal((await db.many("SELECT 1 FROM refund_reconciliations WHERE refund_id=$1 AND result='matched'", [rid])).length, 1);
        assert.equal((await db.many("SELECT 1 FROM outbox_events WHERE aggregate_id=$1 AND payload->>'status'='succeeded'", [rid])).length, 1);
        if (kind === "duplicate") {
          await rejectWrongTrades(rid, plain.transaction_id);
          assert.equal((await service.operation({ userId, requestId: uuid() }, "history", userId, 1, 0)).body.data.items[0].refundStatus, null);
          // The original receipt still has its own full refund budget.
          wrongTrade = true;
          await assert.rejects(service.operation({ userId, requestId: uuid() }, "refund", userId,
            target.purchaseId, true, false, "正常退款"), { code: "PROVIDER_REFUND_MISMATCH" });
          assert.deepEqual(await snapshot(), frozen);
          const normal = await db.one("SELECT id FROM refunds WHERE status='refund_pending'");
          await assert.rejects(service.syncRefund(normal.id), { code: "PROVIDER_REFUND_MISMATCH" });
          assert.deepEqual(await snapshot(), frozen);
          wrongTrade = false;
          assert.equal((await service.syncRefund(normal.id)).status, "succeeded");
          assert.equal(refunds.length, 2);
          await rejectWrongTrades(normal.id, trade.transaction_id);
          assert.equal(refunds[1].transaction_id, plain.transaction_id);
          assert.equal(refunds[1].out_trade_no, undefined);
          assert.equal(refunds[1].amount.refund, pay.amountFen);
        }
        return;
      }
      await assert.rejects(callback({ ...trade, amount: { total: 1, currency: "CNY" } }), {
        code: "PAYMENT_AMOUNT_MISMATCH",
      });
      assert.equal((await db.one("SELECT result FROM payment_reconciliations")).result, "amount_mismatch");
      const total = trade.amount.total;
      await assert.rejects(callback({ ...trade, amount: { total: 0, currency: "CNY" } }), { code: "PAYMENT_AMOUNT_MISMATCH" });
      trade.amount.total = total + 1;
      await assert.rejects(service.queryOrder(pay.paymentId), { code: "PAYMENT_AMOUNT_MISMATCH" });
      trade.amount.total = total;
      assert.deepEqual((await db.many("SELECT reported_amount_fen n FROM payment_reconciliations WHERE result='amount_mismatch' ORDER BY 1")).map(x => x.n), [0, 1, total+1]);
      assert.equal((await db.one("SELECT status FROM payments")).status, "pending");
      assert.equal((await callback(trade)).body.data.status, "succeeded");
      assert.equal((await callback(trade)).body.data.duplicated, true);
      assert.deepEqual(await service.queryOrder(pay.paymentId), { result: "matched", status: "succeeded" });
      const row = await db.one("SELECT * FROM payments");
      assert.equal(row.channel_trade_no, trade.transaction_id);
      const run = async (...args) =>
        (await service.operation({ userId, requestId: uuid(), ...(args[0] === "approve" ? await require("./admin_session")(db) : {}) }, ...args)).body.data;
      for (const [id, pass] of [
        [row.order_id, false],
        [row.membership_purchase_id, true],
      ]) {
        if (!id) continue;
        const table = pass ? "membership_purchases" : "orders";
        const state = async () =>
          (await db.one("SELECT payment_status FROM " + table + " WHERE id=$1", [id])).payment_status;
        assert.equal(await state(), "paid");
        const request = () => run("refund", userId, id, pass, false, "测试");
        if (kind === "shortLease") {
          const originalGate = gate.one;
          gate.one = async () => {
            gate.one = originalGate;
            await db.query("UPDATE refunds SET updated_at=clock_timestamp()-interval '50 seconds'");
            return { enabled: true };
          };
          await assert.rejects(request(), { code: "ORDER_STATE_CONFLICT" });
          assert.equal(attempts.length, 0);
          assert.equal(await state(), "refund_pending");
          return;
        }
        if (kind === "gateDelay") {
          await delayedTakeover(request);
          assert.equal(await state(), "refunded");
          return;
        }
        if (kind === "missingTrade") {
          await db.query("UPDATE payments SET channel_trade_no=NULL");
          const review = await request();
          assert.equal(review.status, "pending_review");
          assert.equal((await run("approve", review.refundId, "审核", "adm_demo")).status, "pending_review");
          const audit = await db.one("SELECT after_diff FROM audit_logs WHERE action='refund.approve' AND business_id=$1", [review.refundId]);
          assert.deepEqual(audit.after_diff, { status: "pending" });
          assert.equal((await db.one("SELECT business_id FROM audit_logs WHERE action='refund.missing_trade'")).business_id, review.refundId);
          assert.equal(refunds.length, 0);
          return;
        }
        if (kind === "lease") {
          const key = { userId, requestId: uuid(), key: uuid(), hash: "b".repeat(64) };
          const keyed = instance => instance.operation(key, "refund", userId, id, pass, false, "测试");
          const sending = assert.rejects(keyed(service), { code: "PROVIDER_TIMEOUT" });
          await checkLease();
          await sending;
          await expireClaim();
          const { id: rid, refund_no: no } = await db.one("SELECT * FROM refunds");
          await Promise.all([service.syncRefund(rid), createOrderPersistence({ db, adapter }).syncRefund(rid)]);
          assert.deepEqual(attempts, [no, no]);
          assert.ok(queries.filter(q => q === no).length >= 2);
          assert.equal((await keyed(service)).body.data.status, "succeeded");
          await assert.rejects(keyed(mockService), { code: "ORDER_STATE_CONFLICT" });
          assert.equal(await state(), "refunded");
          assert.equal(refunds.length, 1);
          return;
        }
        if (kind === "crash") {
          await assert.rejects(request(), /before POST/);
          await expireClaim();
          assert.equal(refunds.length, 0);
        }
        if (kind === "admin") await db.query("UPDATE memberships SET used_delivery_waiver=true");
        if (kind === "rollback") await db.query("ALTER TABLE refunds ADD CONSTRAINT fault CHECK(status <> 'succeeded')");
        if (["rollback", "timeout"].includes(kind)) {
          await assert.rejects(request(), { code: kind === "rollback" ? "23514" : "PROVIDER_TIMEOUT" });
          if (kind === "rollback") await db.query("ALTER TABLE refunds DROP CONSTRAINT fault");
          assert.equal(await state(), "refund_pending");
          assert.equal((await db.one("SELECT status FROM refunds")).status, "refund_pending");
          assert.equal((await db.many("SELECT * FROM refund_reconciliations")).length, 0);
        }
        const [r1, r2] = await Promise.all([request(), request()]);
        assert.equal(r1.refundId, r2.refundId);
        let r = r1;
        if (kind === "admin") assert.ok(r.review);
        if (["rollback", "timeout", "crash"].includes(kind)) {
          const restarted = createOrderPersistence({ db, adapter });
          r = await restarted.syncRefund(r.refundId);
          assert.deepEqual(queries, [refunds[0].out_refund_no]);
        }
        if (r.review) r = await run("approve", r.refundId, "测试", "adm_demo");
        const expected = { SUCCESS: "succeeded", PROCESSING: "refund_pending", ABNORMAL: "refund_pending" }[
          refundStatus
        ];
        assert.equal(r.status, expected);
        assert.equal(
          await state(),
          { SUCCESS: "refunded", PROCESSING: "refund_pending", ABNORMAL: "refund_pending" }[refundStatus],
        );
        const rr = await db.one("SELECT result FROM refund_reconciliations WHERE refund_id=$1", [r.refundId]);
        assert.equal(
          rr.result,
          { SUCCESS: "matched", PROCESSING: "pending", ABNORMAL: "failed" }[refundStatus],
        );
        if (kind === "pass") {
          assert.equal((await db.one("SELECT business_id FROM audit_logs WHERE action='refund.abnormal'")).business_id, r.refundId);
          assert.equal((await db.one("SELECT status FROM memberships")).status, "refund_pending");
        }
        if (kind === "expiry") {
          await db.query("UPDATE memberships SET start_at=start_at-interval '31 days',expires_at=expires_at-interval '31 days'");
          queryStatus = "CLOSED";
          for (let i = 0; i < 2; i++) assert.equal((await service.syncRefund(r.refundId)).status, "failed");
          assert.equal((await db.one("SELECT status FROM memberships")).status, "expired");
          assert.equal((await db.one("SELECT membership_status FROM membership_purchases")).membership_status, "expired");
          assert.equal(await state(), "paid");
          assert.equal((await db.one("SELECT quantity FROM entitlement_ledger WHERE action='expire'")).quantity, 5);
          assert.equal((await db.one("SELECT payload FROM outbox_events WHERE payload->>'action'='expire'")).payload.remainingFreeUses, 0);
          assert.equal((await run("history", userId, 1, 0)).items[0].remainingFreeNoodleUses, 0);
          return;
        }
        if (kind === "admin") {
          queryStatus = "CLOSED";
          assert.equal((await run("approve", r.refundId, "测试", "adm_demo")).status, "refund_pending");
          assert.equal((await service.syncRefund(r.refundId)).status, "failed");
          assert.equal(await state(), "paid");
          assert.equal((await db.one("SELECT status FROM memberships")).status, "active");
          assert.equal((await db.one("SELECT membership_status FROM membership_purchases")).membership_status, "active");
          const next = await request();
          assert.notEqual(next.refundId, r.refundId);
          assert.ok(next.review);
          queryStatus = "SUCCESS";
          const approve = () => run("approve", next.refundId, "再次审核", "adm_demo");
          await Promise.all([approve(), approve()]);
          assert.notEqual(refunds[0].out_refund_no, refunds[1].out_refund_no);
          assert.equal((await service.syncRefund(next.refundId)).status, "succeeded");
          const page = await run("history", userId, 2, 0);
          assert.equal(page.total, 1);
          assert.equal(page.items.length, 1);
          assert.equal(page.items[0].refundStatus, "succeeded");
          assert.equal(page.items[0].refundId, next.refundId);
          assert.equal(page.items[0].refundedFen, 399);
          assert.deepEqual(await run("history", userId, 1, 1), { items: [], total: 1 });
          assert.equal(await state(), "refunded");
          assert.equal((await db.one("SELECT status FROM memberships")).status, "refunded");
          assert.equal((await db.many("SELECT * FROM entitlement_ledger WHERE action='expire'")).length, 1);
        }
        if (kind === "order") {
          await Promise.all([service.syncRefund(r.refundId), service.syncRefund(r.refundId)]);
          assert.equal((await db.many("SELECT * FROM outbox_events WHERE event_type='order.cancelled'")).length, 1);
          assert.equal(await state(), "refunded");
          assert.ok(queries.every(q => q === refunds[0].out_refund_no));
        }
        if (["order", "timeout", "rollback"].includes(kind)) {
          assert.equal((await service.syncRefund(r.refundId)).status, "succeeded");
          assert.equal((await db.many("SELECT * FROM outbox_events WHERE event_type='refund.updated' AND payload->>'status'='succeeded'")).length, 1);
          if (pass) {
            assert.equal((await db.one("SELECT status FROM memberships")).status, "refunded");
            assert.equal((await db.many("SELECT * FROM entitlement_ledger WHERE action='expire'")).length, 1);
          }
        }
        if (kind === "combined") {
          const local = await db.one("SELECT * FROM refunds WHERE id=$1", [r.refundId]);
          await rejectWrongTrades(r.refundId, "second");
          const remote = {
            channelTradeNo: row.channel_trade_no,
            paymentNo: row.payment_no,
            refundNo: local.refund_no,
            channelRefundNo: local.channel_refund_no,
            channel: row.channel,
            status: "succeeded",
            amountFen: r.amountFen,
          };
          assert.equal(await service.reconcile(r.refundId, remote, true), "matched");
          for (const diff of [
            { channelRefundNo: "wrong" },
            { refundNo: "wrong" },
            { paymentNo: "wrong" },
            { channel: "other" },
            { status: "failed" },
          ])
            assert.equal(await service.reconcile(r.refundId, { ...remote, ...diff }, true), "failed");
        }
      }
      assert.equal(refunds.length, ["combined", "admin"].includes(kind) ? 2 : 1);
      assert.equal(
        acceptedTotal(),
        pay.amountFen,
      );
      assert.ok(refunds.every((r) => r.transaction_id === row.channel_trade_no && !r.out_trade_no));
    });
  }
});

test("A04 支付宝不得重放或对账 Mock 资金记录", async t => {
  const { db, api } = await setup(t);
  const { purchaseId } = await api("/membership/purchases", { channel: "convenience", agreed: true });
  const userId = "usr_customer_demo", uuid = crypto.randomUUID;
  const mock = createOrderPersistence({ db });
  const input = { userId, purchaseId, requestId: uuid(), idempotencyKey: uuid(),
    requestHash: "a".repeat(64), payChannel: "wechat_mock" };
  const { paymentId } = (await mock.preparePayment(input)).body.data;
  await mock.simulate({ userId, paymentId, result: "succeeded", requestId: uuid() });
  const key = { userId, requestId: uuid(), key: uuid(), hash: "b".repeat(64) };
  const refund = service => service.operation(key, "refund", userId, purchaseId, true, false, "测试");
  const { refundId, status } = (await refund(mock)).body.data;
  assert.equal(status, "succeeded");
  const snapshot = () => db.one(`SELECT (SELECT jsonb_agg(p) FROM payments p) payments,
    (SELECT jsonb_agg(r) FROM refunds r) refunds, (SELECT jsonb_agg(m) FROM membership_purchases m) purchases,
    (SELECT count(*) FROM payment_reconciliations) pc, (SELECT count(*) FROM refund_reconciliations) rc`);
  const before = await snapshot();
  const adapter = createAdapter({ env: { H404_PAYMENT_PROVIDER: "alipay", H404_ALIPAY_APP_ID: "fake" } });
  for (const action of [s => s.preparePayment(input), refund, s => s.syncRefund(refundId),
    async s => s.operation(await require("./admin_session")(db), "approve", refundId, "审核", "adm_demo"),
    s => s.retryExceptionRefund(refundId), s => s.reconcile(paymentId, {}), s => s.reconcile(refundId, {}, true)]) {
    await assert.rejects(async () => action(createOrderPersistence({ db, adapter })), { code: "ORDER_STATE_CONFLICT" });
  }
  assert.deepEqual(await snapshot(), before);
});

for (const kind of ["product", "pass", "combined"]) {
  test("A04 首次预支付过期清理 " + kind, async t => {
    const { db, api, order, quote, buy } = await setup(t);
    if (kind === "product") await buy("convenience");
    const target = kind === "pass"
      ? await api("/membership/purchases", { channel: "convenience", agreed: true })
      : await order(await quote(1, kind === "combined"));
    if (kind === "pass") await db.query("UPDATE membership_purchases SET created_at=now()-interval '6 minutes'");
    else await db.query("UPDATE quotes SET expires_at=now()-interval '1 second'");
    const adapter = createAdapter();
    let calls = 0;
    adapter.prepay = async () => { calls++; };
    const service = createOrderPersistence({ db, adapter });
    const input = { userId: "usr_customer_demo", orderId: target.orderId, purchaseId: target.purchaseId,
      requestId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), requestHash: "a".repeat(64), payChannel: "wechat_mock" };
    for (let i = 0; i < 2; i++) {
      await assert.rejects(service.preparePayment(input), { code: "ORDER_STATE_CONFLICT", message: "订单不可支付", status: 409 });
      assert.equal(await db.one("SELECT 1 FROM idempotency_keys WHERE idempotency_key=$1", [input.idempotencyKey]), null);
      if (kind !== "pass") {
        assert.equal((await db.one("SELECT payment_status FROM orders")).payment_status, "closed");
        assert.deepEqual(await db.many("SELECT status FROM inventory_reservations"), [{ status: "released" }]);
      }
      if (kind !== "product") assert.deepEqual(await db.one("SELECT payment_status,membership_status FROM membership_purchases"),
        { payment_status: "closed", membership_status: "expired" });
      else assert.deepEqual(await db.many("SELECT action FROM entitlement_ledger WHERE order_id=$1 ORDER BY action", [target.orderId]),
        [{ action: "release" }, { action: "reserve" }]);
      assert.equal(calls, 0);
    }
  });
}

for (const payChannel of ["wechat_mock", "alipay_mock"]) {
  for (const late of [true, false]) test("A04 异常退款 " + payChannel + (late ? " late" : " duplicate"), async t => {
    const { db, api, order, quote } = await setup(t);
    const service = createOrderPersistence({ db });
    const userId = "usr_customer_demo", uuid = crypto.randomUUID;
    const target = late ? await order(await quote()) :
      await api("/membership/purchases", { channel: "convenience", agreed: true });
    const { paymentId } = (await service.preparePayment({ userId, payChannel, orderId: target.orderId,
      purchaseId: target.purchaseId, requestId: uuid(), idempotencyKey: uuid(), requestHash: "b".repeat(64) })).body.data;
    const p = await db.one("SELECT * FROM payments WHERE id=$1", [paymentId]);
    if (late) await service.closeOrder(paymentId);
    else await service.callback(receiptFor(p, "succeeded"), payChannel, uuid());
    const trade = late ? p.channel_trade_no : uuid();
    const callback = async () => (await service.callback(receiptFor({ ...p, channel_trade_no: trade }, "succeeded"), payChannel, uuid())).body.data;
    const first = await callback();
    assert.equal(first.status, "refund_pending");
    assert.equal(first.duplicated, false);
    const rid = first.refundId;
    const digest = crypto.createHash("sha256").update(paymentId + ":" + trade).digest("hex").slice(0, 24);
    assert.equal(rid, "rf_" + digest);
    if (late) {
      await db.query("UPDATE refunds SET payment_id=NULL,refund_no=$2 WHERE id=$1", [rid, "R" + digest.toUpperCase()]);
      assert.deepEqual(await callback(), { ...first, duplicated: true });
    }
    for (const r of await Promise.all([service.syncRefund(rid), service.syncRefund(rid)])) {
      assert.equal(r.status, "succeeded");
      assert.equal(r.paymentId, paymentId);
    }
    assert.deepEqual(await callback(), { ...first, duplicated: true, status: "succeeded" });
    const r = await db.one("SELECT * FROM refunds WHERE id=$1", [rid]);
    assert.equal(await require("../payment/shared").refundTrade(db, r, p.channel_trade_no), trade);
    assert.equal((await db.many("SELECT 1 FROM refund_reconciliations WHERE result='matched'")).length, 1);
    assert.equal(await service.reconcile(rid, { paymentNo: p.payment_no, channelTradeNo: trade, channel: payChannel,
      refundNo: r.refund_no, channelRefundNo: r.channel_refund_no, amountFen: p.amount_fen, status: "succeeded" }, true), "matched");
    if (late) assert.equal((await db.one("SELECT payment_status FROM orders")).payment_status, "closed");
    else {
      assert.equal((await db.one("SELECT status FROM memberships")).status, "active");
      const history = (await service.operation({ userId, requestId: uuid() }, "history", userId, 1, 0)).body.data;
      assert.equal(history.items[0].refundId, null);
      const normal = (await service.operation({ userId, requestId: uuid() }, "refund", userId, target.purchaseId, true, false, "正常退款")).body.data;
      assert.notEqual(normal.refundId, rid);
      assert.equal(normal.status, "succeeded");
    }
  });
}

test("A04 渠道冲突仍清理同一用户的过期订单", async t => {
  const { db, service, row, order, quote } = await intent(t);
  const other = await order(await quote());
  await db.query("UPDATE quotes SET expires_at=now()-interval '1 second' WHERE id=(SELECT quote_id FROM orders WHERE id=$1)", [other.orderId]);
  await assert.rejects(service.preparePayment({ userId: "usr_customer_demo", orderId: row.order_id,
    payChannel: "alipay_mock", requestId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(),
    requestHash: "c".repeat(64) }), { code: "PAYMENT_PENDING", message: "请先结束上一笔模拟付款", status: 409 });
  assert.equal((await db.one("SELECT payment_status FROM orders WHERE id=$1", [other.orderId])).payment_status, "closed");
  assert.equal((await db.one("SELECT status FROM payments")).status, "pending");
});
