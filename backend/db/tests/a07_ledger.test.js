"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./workbench_server");
const admin = "mock-admin-adm_demo",
  buyer = "mock-customer-usr_customer_demo",
  store = "mock-merchant-mer_hot_a",
  runner = "mock-runner-run_demo_001";
const root = "/admin/finance/",
  hot = "hot_food",
  shop = "convenience";
const reason = "isolated fixture";
async function fixture(t, legacy = false) {
  const ctx = await setup(t, "1", undefined, legacy);
  // Current HTTP writers require the additive label schema while generating fixtures.
  if (legacy) {
    const labels = (await require("../migrate").filesIn()).find(f => f.version === "0028_display_numbers");
    await ctx.db.query(labels.sql);
  }
  const { api, db } = ctx;
  const config = (skuId = "sku_hot_a_800", priceFen = 307) =>
    api(admin, root + "price", { skuId, priceFen, reason, expectedRevision: 0 });
  async function order(channel = hot, cross = false, couponId) {
    const items = (
      channel === shop
        ? ["sku_conv_test_750"]
        : cross
          ? ["sku_hot_a_800", "sku_hot_b_800"]
          : ["sku_hot_a_800"]
    ).map((skuId) => ({ skuId, quantity: 2 }));
    const { quoteId } = await api(buyer, "/checkout/quote", {
      channel,
      items,
      addressId: "addr_demo_001",
      couponId,
    });
    const { orderId } = await api(buyer, "/orders", { quoteId });
    const { paymentId } = await api(buyer, "/orders/" + orderId + "/pay", { payChannel: "wechat_mock" });
    return {
      orderId,
      paymentId,
      pay: (status = 200) => api(buyer, "/mock/payments/" + paymentId + "/succeed", {}, status),
    };
  }
  async function trip(channel, ids, afterLock) {
    const id = ids[0];
    await db.query(
      `INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
     VALUES($1,'run_demo_001','campus_demo',$2,1,1,1,'open')`,
      [id, channel],
    );
    await db.query("UPDATE merchant_orders SET kitchen_status='ready' WHERE order_id=ANY($1)", [ids]);
    await db.query("UPDATE orders SET fulfillment_status='delivered' WHERE id=ANY($1)", [ids]);
    await db.query(
      "UPDATE delivery_tasks SET trip_id=$1,runner_id='run_demo_001',status='delivered' WHERE order_id=ANY($2)",
      [id, ids],
    );
    await db.query("UPDATE runner_trips SET status='locked' WHERE id=$1", [id]);
    if (afterLock) await afterLock(id);
    const finish = () => db.one("UPDATE runner_trips SET status='completed' WHERE id=$1 RETURNING *", [id]);
    return (await Promise.all([finish(), finish()]))[0];
  }
  const ledger = () => api(admin, root + "ledger");
  return { ...ctx, config, order, trip, ledger };
}
test("A07 cross-store, missing prices, concurrency, review, restart, scope and audit", async (t) => {
  const { api, db, order, config, trip, ledger, restart } = await fixture(t);
  await config();
  const { pay, orderId } = await order(hot, true);
  await Promise.all([pay(), pay()]);
  const first = await ledger();
  assert.equal(first.unconfigured.length, 1);
  assert.equal(first.items.filter((x) => x.entry_type === "product_income").length, 1);
  await config("sku_hot_b_800", 401);
  assert.equal((await trip(hot, [orderId])).reward_fen, 150);
  const { day, week } = await db.one(`SELECT d::date::text AS day,date_trunc('week',d)::date::text AS week
 FROM (SELECT now() AT TIME ZONE 'Asia/Shanghai' d) x`);
  const totals = (await api(admin, root + "daily?date=" + day)).items;
  assert.equal(totals.find((x) => x.category === "goods_payable").amount_fen, "1416");
  const gen = () => api(admin, root + "generate", { week, reason });
  const [a, b] = await Promise.all([gen(), gen()]);
  assert.equal(a.items.length, 3);
  const expected = { mer_hot_a: "614", mer_hot_b: "802", run_demo_001: "150" };
  for (const sheet of a.items) {
    assert.equal(sheet.total_fen, expected[sheet.owner_id]);
    const lines = await db.many(`SELECT counterparty_type,counterparty_id,sum(amount_fen) total
      FROM finance_lines JOIN settlement_entries ON id=entry_id WHERE sheet_id=$1 GROUP BY 1,2`, [sheet.id]);
    assert.deepEqual(lines, [{ counterparty_type: sheet.owner_type, counterparty_id: sheet.owner_id, total: sheet.total_fen }]);
  }
  assert.deepEqual(a.items.map((x) => x.id).sort(), b.items.map((x) => x.id).sort());
  const sheetId = a.items[0].id;
  const review = (status, code) => api(admin, root + "review", { sheetId, status, reason }, code);
  await review("rejected");
  const results = await Promise.all([review("approved", [200, 409]), review("approved", [200, 409])]);
  assert.equal(results.filter(Boolean).length, 1);
  await review("settled_mock");
  await review("settled_mock", 409);
  await restart();
  assert.equal((await ledger()).prices.length, 2);
  assert.equal((await ledger()).items.length, 7);
  assert.equal((await gen()).items.find((x) => x.id === sheetId).status, "settled_mock");
  assert.equal((await api(store, "/merchant/bills")).items[0].amount_fen, 614);
  assert.equal((await api(runner, "/runner/earnings")).items.length, 1);
  await api(store, "/merchant/bills?merchantId=mer_hot_b", null, 403);
  await api(runner, "/runner/earnings?runnerId=run_demo_002", null, 403);
  for (const who of [buyer, store, runner, null]) await api(who, root + "ledger", null, who ? 403 : 401);
  await db.query("UPDATE merchant_members SET active=false WHERE merchant_id='mer_hot_a'");
  await api(store, "/merchant/bills", null, 401);
  const logs = await db.many("SELECT * FROM audit_logs WHERE action LIKE 'finance.%'");
  assert.ok(logs.length >= 8);
  for (const l of logs)
    assert.ok(
      l.actor_id === "adm_demo" && l.created_at && l.summary === reason && l.after_diff.deltaFen != null,
    );
});
test("A07 dual membership legs and refunds", async (t) => {
  const { api, ledger, db } = await fixture(t);
  for (const channel of [hot, shop]) {
    const path = "/membership/purchases/";
    const { purchaseId } = await api(buyer, path.slice(0, -1), { channel, agreed: true });
    const { paymentId } = await api(buyer, path + purchaseId + "/pay", { payChannel: "wechat_mock" });
    await api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
    await api(buyer, path + purchaseId + "/refund", {});
    const { day } = await db.one("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day");
    const daily = await api(admin, root + "daily?date=" + day);
    assert.equal(daily.items.find(x => x.channel === channel && x.category === "refund").membership_refund_fen, "-399");
    assert.deepEqual(
      (await ledger()).items
        .filter((x) => x.channel === channel)
        .map((x) => x.amount_fen)
        .sort(),
      [-399, 399],
    );
  }
});
test("A07 discount, rollback and full reversal", async (t) => {
  const { api, db, order, config, ledger } = await fixture(t);
  await config();
  const { orderId, pay } = await order(hot, false, "c2");
  await db.query(
    "ALTER TABLE settlement_entries ADD CONSTRAINT inject CHECK(entry_type<>'goods_payable') NOT VALID",
  );
  await pay(500);
  assert.equal((await ledger()).items.length, 0);
  assert.equal((await db.one("SELECT status FROM payments")).status, "pending");
  await db.query("ALTER TABLE settlement_entries DROP CONSTRAINT inject");
  await pay();
  const r = await api(buyer, "/orders/" + orderId + "/refund", { reason });
  await api(admin, "/admin/refunds/" + r.refundId + "/approve", { reason });
  const entries = (await ledger()).items;
  assert.equal(entries.find((x) => x.entry_type === "discount").amount_fen, -200);
  assert.equal(entries.find((x) => x.entry_type === "reversal").amount_fen, -614);
  assert.equal(
    entries.reduce((s, x) => s + x.amount_fen, 0),
    0,
  );
  await assert.rejects(db.query("DELETE FROM settlement_entries"), /append only/);
});
test("A07 partial refund freezes payable and limits cumulative refunds", async (t) => {
  const { db, order, trip, config, ledger } = await fixture(t);
  await config();
  const { pay, orderId, paymentId } = await order();
  await pay();
  await trip(hot, [orderId]);
  const refund = (n) =>
    db.query(
      `INSERT INTO refunds(id,refund_no,order_id,payment_id,amount_fen,reason,channel,status)
 VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,'fixture','wechat_mock','succeeded')`,
      [orderId, paymentId, n],
    );
  await refund(100);
  assert.equal((await ledger()).items.find((x) => x.entry_type === "goods_payable").available, false);
  await assert.rejects(refund(1700), /refund exceeds/);
  await refund(1600);
  assert.equal((await ledger()).items.find((x) => x.entry_type === "reversal").amount_fen, -614);
});
test("A07 ten batch tiers, revision and frozen historical snapshot", async (t) => {
  const { api, db, order, trip, ledger } = await fixture(t);
  for (const channel of [hot, shop]) {
    const rates = channel === hot ? [150, 260, 330, 400, 450] : [120, 200, 270, 320, 350];
    for (let n = 1; n <= 6; n++) {
      const ids = [];
      for (let i = 0; i < (n === 6 ? 1 : n); i++) {
        const o = await order(channel);
        await o.pay();
        ids.push(o.orderId);
      }
      if (n === 6) await api(admin, root + "rates", { expectedRevision: 1, channel, rates: [111, 222, 333, 444, 555], reason });
      const row = await trip(channel, ids);
      assert.equal(row.reward_fen, n === 6 ? 111 : rates[n - 1]);
      assert.equal(row.pricing_revision, n === 6 ? 2 : 1);
    }
    const rows = await db.many(
      "SELECT * FROM runner_trips WHERE channel=$1 AND pricing_revision=1 ORDER BY order_count",
      [channel],
    );
    assert.deepEqual(
      rows.map((x) => x.reward_fen),
      rates,
    );
    assert.equal(
      (await ledger()).items.filter((x) => x.channel === channel && x.entry_type === "runner_payable").length,
      6,
    );
  }
});
test("A07 frozen sheet, settled adjustment, late refund and reason", async (t) => {
  const { api, db, order, trip, config, ledger } = await fixture(t);
  await config();
  const { pay, orderId } = await order();
  await pay();
  await trip(hot, [orderId]);
  const { week } = await db.one(
    "SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text AS week",
  );
  const gen = await api(admin, root + "generate", { week, reason });
  const sheetId = gen.items.find((x) => x.owner_type === "merchant").id;
  const entryId = (await ledger()).items.find((x) => x.entry_type === "goods_payable").id;
  const review = (status, code) => api(admin, root + "review", { sheetId, status, reason }, code);
  await api(admin, root + "hold", { entryId, frozen: true, reason, expectedVersion: 0 });
  await review("approved", 409);
  await api(admin, root + "hold", { entryId, frozen: false, reason, expectedVersion: 0 }, 409);
  const expectedVersion = (await ledger()).items.find(x => x.id === entryId).hold_version;
  await api(admin, root + "hold", { entryId, frozen: false, reason, expectedVersion });
  await review("approved");
  await review("settled_mock");
  await api(admin, root + "adjust", { entryId, deltaFen: -1, reason: "  " }, 400);
  const adjust = () =>
    api(admin, root + "adjust", { entryId, deltaFen: -1, reason }, 200, "POST", "correction");
  assert.deepEqual(await adjust(), await adjust());
  const r = await api(buyer, "/orders/" + orderId + "/refund", { reason });
  await api(admin, "/admin/refunds/" + r.refundId + "/approve", { reason });
  const { items } = await ledger();
  assert.equal(items.find((x) => x.entry_type === "reversal").available, true);
  assert.equal(items.filter((x) => x.entry_type === "compensation").length, 1);
  assert.equal(items.find(x=>x.entry_type==="compensation").available,true);
});
test("A07 incomplete batch goes to exception; memory Mock remains isolated", async (t) => {
  const { db, ledger } = await fixture(t);
  await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
 VALUES('missing','run_demo_001','campus_demo','hot_food',1,150,1,'completed')`);
  const state = await ledger();
  assert.equal(state.exceptions[0].id, "missing");
  assert.equal(state.items.length, 0);
  const old = process.env.H404_DB_MODE;
  delete process.env.H404_DB_MODE;
  t.after(() => {
    if (old !== undefined) process.env.H404_DB_MODE = old;
  });
  const server = await require("../../mock/server").start(0);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const res = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1/admin/finance/ledger", {
    headers: { authorization: "Bearer " + admin },
  });
  assert.equal(res.status, 404);
});
test("A07 combined payment splits membership and paid noodle services", async (t) => {
  const { api, ledger } = await fixture(t);
  const q = await api(buyer, "/checkout/quote", {
    channel: shop,
    addressId: "addr_demo_001",
    items: [{ skuId: "shop-noodles::普通桶", quantity: 6 }],
    noodleQty: 6,
    buyPass: true,
  });
  const { orderId } = await api(buyer, "/orders", { quoteId: q.quoteId, agreed: true });
  const { paymentId, amountFen } = await api(buyer, "/orders/" + orderId + "/pay", {
    payChannel: "wechat_mock",
  });
  await api(buyer, "/mock/payments/" + paymentId + "/succeed", {});
  const { items } = await ledger();
  assert.equal(items.length, 5);
  assert.ok(items.every((x) => x.business_ref_id === paymentId && x.channel === shop));
  assert.equal(items.find((x) => x.entry_type === "membership_income").amount_fen, 399);
  assert.ok(items.find((x) => x.entry_type === "noodle_fee_income").amount_fen > 0);
  assert.equal(
    items.reduce((s, x) => s + x.amount_fen, 0),
    amountFen,
  );
});

const { createOrderPersistence, receiptFor } = require("../pg_orders");
const uuid = require("node:crypto").randomUUID;
async function paidBatch(order, count) {
  const ids = [];
  while (ids.length < count) {
    const o = await order();
    await o.pay();
    ids.push(o.orderId);
  }
  return ids;
}

for (const cancel of [false, true]) test("A07 locked quote after " + (cancel ? "cancellation" : "rate change"), async t => {
  const { api, db, order, trip, ledger } = await fixture(t);
  const ids = await paidBatch(order, 3);
  const row = await trip(hot, ids, async () => {
    await api(admin, root + "rates", { expectedRevision: 1, channel: hot, rates: [150,260,280,400,450], reason });
    if (cancel) await db.query("UPDATE delivery_tasks SET status='cancelled' WHERE order_id=$1", [ids[0]]);
  });
  assert.deepEqual([row.reward_fen,row.order_count,row.pricing_revision], [330,3,1]);
  assert.equal(row.status, cancel ? "exception" : "completed");
  const state = await ledger();
  assert.deepEqual(state.items.filter(e => e.entry_type==="runner_payable").map(e=>e.amount_fen), cancel ? [] : [330]);
  if (cancel) assert.equal(state.exceptions[0].reward_fen,330);
});

test("A07 void and reissue after one of two payables reverses", async t => {
  const { db, api, order, trip, config } = await fixture(t);
  await config();
  const ids = await paidBatch(order,2);
  await trip(hot,ids);
  const { week } = await db.one("SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text AS week");
  const generate = async () => (await api(admin,root+"generate",{ week,reason })).items.find(s=>s.owner_type==="merchant");
  const review = (sheetId,status,code) => api(admin,root+"review",{ sheetId,status,reason },code);
  const first = await generate();
  assert.equal(first.total_fen,"1228");
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{ reason });
  await api(admin,"/admin/refunds/"+r.refundId+"/approve",{ reason });
  await review(first.id,"approved",409);
  await review(first.id,"voided");
  const next = await generate();
  assert.notEqual(next.id,first.id);
  assert.equal(next.total_fen,"614");
  await review(next.id,"approved");
  await review(next.id,"settled_mock");
  await review(next.id,"voided",409);
  assert.equal((await generate()).id,next.id);
  assert.equal((await db.many("SELECT FROM finance_lines WHERE sheet_id=$1",[first.id])).length,2);
  assert.ok(await db.one("SELECT FROM audit_logs WHERE business_id=$1 AND after_diff->'value'->>'status'='voided'",[first.id]));
});

for (const late of [true,false]) test("A07 exception net " + (late?"late":"duplicate"), async t => {
  const { db, order, api } = await fixture(t);
  const service = createOrderPersistence({ db });
  const o = await order();
  const p = await db.one("SELECT * FROM payments");
  if (late) await service.closeOrder(o.paymentId);
  else await o.pay();
  const receipt = receiptFor({ ...p,channel_trade_no: late?p.channel_trade_no:uuid() },"succeeded");
  const callback = async () => (await service.callback(receipt,p.channel,uuid())).body.data;
  const r = await callback();
  assert.equal((await callback()).duplicated,true);
  assert.equal((await service.syncRefund(r.refundId)).status,"succeeded");
  await callback();
  const { net, receipts, day } = await db.one(`SELECT sum(amount_fen) net,
    count(*) FILTER(WHERE entry_type='exception_receipt') receipts,
    (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day FROM settlement_entries`);
  assert.deepEqual([net,receipts],[late?"0":"1700","1"]);
  const daily = await api(admin,root+"daily?date="+day);
  assert.equal(daily.items.find(x=>x.category==="refund").exception_refund_fen,"-1700");
});

test("A07 CLOSED restores missing payable after configuration", async t => {
  const { db, api, order, config, ledger, trip } = await fixture(t);
  const ids = await paidBatch(order,1);
  await trip(hot,ids);
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{ reason });
  await config();
  const mock = require("../payment").createAdapter({ db });
  const adapter = { ...mock, refund: async input => ({ ...await mock.refund(input),status:"closed" }) };
  const service = createOrderPersistence({ db,adapter });
  await service.operation({ requestId:uuid(), ...await require("./admin_session")(db) },"approve",r.refundId,reason,"adm_demo");
  assert.equal((await db.one("SELECT payment_status FROM orders")).payment_status,"paid");
  assert.equal((await ledger()).items.find(e=>e.entry_type==="goods_payable").amount_fen,614);
});

test("A07 approved partial then remaining refund via service", async t => {
  const { db, api, order, config, ledger, trip } = await fixture(t);
  await config();
  const ids = await paidBatch(order,1);
  await trip(hot,ids);
  for (const refundFen of [100,1600]) {
    const r = await api(buyer,"/orders/"+ids[0]+"/refund",{ reason });
    assert.equal(r.amountFen,refundFen===100?1700:1600);
    await api(admin,"/admin/refunds/"+r.refundId+"/approve",{ reason,refundFen });
    assert.equal((await db.one("SELECT payment_status FROM orders")).payment_status,
      refundFen===100?"partially_refunded":"refunded");
  }
  const { day } = await db.one("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day");
  const daily = await api(admin, root + "daily?date=" + day);
  assert.equal(daily.items.find(x => x.category === "refund").goods_refund_fen, "-1700");
  assert.deepEqual((await ledger()).items.filter(e=>e.entry_type==="reversal").map(e=>e.amount_fen),[-614]);
});

test("A07 large configured cost survives confirmation", async t => {
  const { order, config, ledger } = await fixture(t);
  await config(undefined,1500000000);
  await paidBatch(order,1);
  assert.equal((await ledger()).items.find(e=>e.entry_type==="goods_payable").amount_fen,3000000000);
});

test("A07 nonempty upgrade resolves trip and rejects unknown references", async t => {
  const { db } = await require("./isolated").isolated(t,{ empty:true });
  const files = await require("../migrate").filesIn();
  for (const f of files.slice(0,5)) await db.query(f.sql);
  await require("../seed").seed(db);
  await db.query("INSERT INTO runners(id,user_id,campus_id,status) VALUES('run','pg01_customer','pg01_campus','active')");
  await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
    VALUES('trip','run','pg01_campus','hot_food',1,150,1,'open')`);
  await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,counterparty_type,counterparty_id,
    entry_type,amount_fen,settlement_key,status) VALUES('old','trip','unknown','runner','run','runner_payable',150,'old','recorded')`);
  await assert.rejects(db.query(files[5].sql),/unresolved settlement channel/);
  await db.query("UPDATE settlement_entries SET business_ref_id='trip'");
  await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,counterparty_type,counterparty_id,
    entry_type,amount_fen,settlement_key,status) SELECT s,'trip','trip','runner','run','runner_payable',150,s,s
    FROM unnest(ARRAY['paid_mock','void','approved','pending_review']) s`);
  await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status,locked_at)
    VALUES('done','run','pg01_campus','hot_food',1,150,1,'completed',now());
    INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,counterparty_type,counterparty_id,
    entry_type,amount_fen,settlement_key,status) VALUES('valid','trip','done','runner','run','runner_payable',150,'legacy-run','recorded')`);
  for (const f of files.slice(5)) await db.query(f.sql);
  assert.deepEqual(await db.many("SELECT id FROM finance_available WHERE available"),[]);
  await db.query("SELECT book('runner_payable','trip','done','hot_food',150,'runner','run')");
  assert.equal((await db.many("SELECT FROM settlement_entries WHERE business_ref_id='done'")).length,1);
  assert.equal((await db.one("SELECT frozen FROM finance_holds WHERE entry_id='old'")).frozen,true);
  assert.equal((await db.one("SELECT channel FROM settlement_entries WHERE id='old'")).channel,hot);
});

test("A07 partial approval between stores permits acceptance, ready and delivery", async t => {
  const { db, api, order, trip, config } = await fixture(t);
  const second = "mock-merchant-mer_hot_b";
  await api(second,"/merchant/settings/accept-mode",{acceptMode:"manual"},200,"PATCH");
  const o = await order(hot,true);
  await o.pay();
  const [a,b] = await db.many("SELECT * FROM merchant_orders ORDER BY merchant_id");
  assert.deepEqual([a.kitchen_status,b.kitchen_status],["accepted","pending"]);
  const act = (user,m,action,status) => api(user,"/merchant/orders/"+m.id+"/"+action,{},status);
  const r = await api(buyer,"/orders/"+o.orderId+"/refund",{reason});
  await act(second,b,"accept",409);
  await api(admin,"/admin/refunds/"+r.refundId+"/approve",{reason,refundFen:100});
  const log = await db.one("SELECT * FROM audit_logs WHERE action='refund.approve'");
  assert.deepEqual([log.before_diff.amountFen,log.after_diff.amountFen,log.after_diff.deltaFen],
    [r.amountFen,100,100-r.amountFen]);
  await config();
  await act(second,b,"accept");
  await act(store,a,"ready");
  await act(second,b,"ready");
  assert.equal((await db.one("SELECT fulfillment_status FROM orders")).fulfillment_status,"ready");
  assert.equal((await trip(hot,[o.orderId])).status,"completed");
});

test("A07 locked ownership and audited exception resolution once", async t => {
  const { db, api, order, trip, ledger } = await fixture(t);
  const ids = await paidBatch(order,3);
  await trip(hot,ids,async id => {
    for (const field of ["runner_id","channel","campus_id"])
      await assert.rejects(db.query("UPDATE runner_trips SET "+field+"='changed' WHERE id=$1",[id]),/ownership is immutable/);
    await db.query("UPDATE delivery_tasks SET status='cancelled' WHERE order_id=$1",[id]);
  });
  const [ex] = (await ledger()).exceptions;
  assert.deepEqual([ex.runner_id,ex.channel,ex.campus_id],["run_demo_001",hot,"campus_demo"]);
  const body = {tripId:ex.id,approvedFen:301,reason};
  await api(runner,root+"resolve",body,403);
  await api(admin,root+"resolve",{...body,approvedFen:1.5},400);
  const resolve = () => api(admin,root+"resolve",body,200,"POST","resolve-key");
  const [a,b] = await Promise.all([resolve(),resolve()]);
  assert.deepEqual(a,b);
  assert.equal(a.originalFen,330);
  for (const sql of ["UPDATE runner_trips SET locked_tasks='{}'", "DELETE FROM runner_trips",
    "UPDATE delivery_tasks SET trip_id=NULL","UPDATE runner_trips SET reward_fen=10"])
    await assert.rejects(db.query(sql),/immutable|append only/);
  await api(admin,root+"resolve",body,409);
  const state = await ledger();
  assert.equal(state.exceptions.length,0);
  assert.deepEqual(state.items.filter(e=>e.entry_type==="runner_payable").map(e=>e.amount_fen),[301]);
  const audit = await db.one("SELECT * FROM audit_logs WHERE action='finance.resolve'");
  assert.equal(audit.before_diff.reward_fen,330);
  assert.equal(audit.after_diff.value.approvedFen,301);
  const {day} = await db.one("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day");
  assert.deepEqual((await api(admin,root+"daily?date="+day)).counterparties,
    [{channel:hot,counterparty_type:"runner",counterparty_id:ex.runner_id,amount_fen:"301"}]);
});

test("A07 prior week reissue defers both legs of cross-week refund", async t => {
  const { db, api, order, trip, config } = await fixture(t);
  await config();
  await db.query(`CREATE FUNCTION prior_week() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW.created_at:=now()-interval '7 days'; RETURN NEW; END $$;
    CREATE TRIGGER prior_week BEFORE INSERT ON settlement_entries FOR EACH ROW
    WHEN(NEW.entry_type='goods_payable') EXECUTE FUNCTION prior_week()`);
  const ids = await paidBatch(order,2);
  await trip(hot,ids);
  const {week,prior} = await db.one(`SELECT d::date::text AS week,(d::date-7)::text AS prior
    FROM (SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai') d) x`);
  const gen = async week => (await api(admin,root+"generate",{week,reason})).items.find(x=>x.owner_type==="merchant");
  const first = await gen(prior);
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
  await api(admin,"/admin/refunds/"+r.refundId+"/approve",{reason});
  await api(admin,root+"review",{sheetId:first.id,status:"voided",reason});
  const next = await gen(prior);
  assert.equal(next.total_fen,"614");
  await api(admin,root+"review",{sheetId:next.id,status:"approved",reason});
  const pair = await gen(week);
  assert.equal(pair.total_fen,"0");
  assert.equal((await db.many("SELECT FROM finance_lines WHERE sheet_id=$1",[pair.id])).length,2);
  await api(admin,root+"review",{sheetId:pair.id,status:"approved",reason});
});

async function upgradeIdentity(db) {
  // Restore the isolated pre-0009 schema, including unlabeled historical orders.
  await db.query("ALTER TABLE orders DROP COLUMN display_order_no, DROP COLUMN business_date; DROP TABLE daily_order_counters");
  for (const file of (await require("../migrate").filesIn()).slice(8))
    await db.withTransaction(tx => tx.query(file.sql));
}

for (const mode of ["single", "duplicate", "paid_mock"]) test("A07 upgrade legacy merchant " + mode, async t => {
  const copies = mode === "duplicate" ? 2 : 1;
  const { api, db, config, order, trip } = await fixture(t, true);
  const ids = await paidBatch(order, 1);
  await trip(hot, ids);
  await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,
    counterparty_type,counterparty_id,entry_type,amount_fen,settlement_key,status)
    SELECT 'old-'||n,'merchant_order',id,channel,'merchant',merchant_id,'goods_payable',614,'legacy-'||n,$2
    FROM merchant_orders CROSS JOIN generate_series(1,$1) n`, [copies, mode === "paid_mock" ? mode : "recorded"]);
  await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,
    counterparty_type,counterparty_id,entry_type,amount_fen,settlement_key,status)
    VALUES('void','trip','old-void','hot_food','runner','run_demo_001','runner_payable',330,'void','void')`);
  await upgradeIdentity(db);
  if (copies === 2) {
    for (const entryId of ["old-1","old-2"]) {
      await api(admin,root+"hold",{entryId,frozen:false,reason},409);
      assert.deepEqual(await db.many("SELECT id FROM finance_available WHERE available AND id LIKE 'old-%'"),[]);
    }
    await db.query("DELETE FROM finance_holds WHERE entry_id LIKE 'old-%'");
  }
  await config();
  await db.query("SELECT price_store(id) FROM merchant_orders");
  assert.equal((await db.many("SELECT FROM settlement_entries WHERE entry_type='goods_payable'")).length,copies);
  const { day, week } = await db.one(`SELECT d::date::text AS day,date_trunc('week',d)::date::text AS week
    FROM (SELECT now() AT TIME ZONE 'Asia/Shanghai' d) x`);
  const daily = await api(admin,root+"daily?date="+day);
  assert.equal(daily.items.find(x=>x.category==="runner_payable").amount_fen,"150");
  assert.equal(daily.counterparties.find(x=>x.counterparty_type==="runner").amount_fen,"150");
  if (copies === 2) assertNoDailyPayable(daily,"merchant","goods_payable");
  const sheets = await api(admin,root+"generate",{week,reason});
  assert.deepEqual(sheets.items.filter(x=>x.owner_type==="merchant").map(x=>x.total_fen),mode==="single"?["614"]:[]);
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
  await api(admin,"/admin/refunds/"+r.refundId+"/approve",{reason});
  await db.query("SELECT reverse_goods(id) FROM merchant_orders");
  assert.deepEqual(await db.one(`SELECT sum(amount_fen) net,count(*) FILTER(WHERE entry_type='reversal') reversals
    FROM settlement_entries WHERE business_ref_type='merchant_order'`),{net:"0",reversals:"1"});
  if (mode === "paid_mock") {
    const generate = async () => (await api(admin,root+"generate",{week,reason})).items.filter(x=>x.owner_type==="merchant");
    const [sheet] = await generate();
    assert.equal(sheet.total_fen,mode==="paidDebit"?"-514":"-614");
    if (mode==="paidDebit") assert.deepEqual(await db.many(
      "SELECT amount_fen FROM finance_lines JOIN settlement_entries ON entry_id=id WHERE sheet_id=$1",[sheet.id]),
      [{amount_fen:"-514"}]);
    assert.deepEqual((await generate()).map(x=>x.id),[sheet.id]);
    assert.deepEqual(await db.many(`SELECT e.entry_type FROM active_lines l JOIN settlement_entries e
      ON e.id=l.entry_id WHERE l.sheet_id=$1`,[sheet.id]),[{entry_type:"reversal"}]);
    for (const status of ["approved","settled_mock"])
      await api(admin,root+"review",{sheetId:sheet.id,status,reason});
    const next = (await db.one("SELECT ($1::date+7)::text week",[week])).week;
    assert.deepEqual((await api(admin,root+"generate",{week:next,reason})).items.filter(x=>x.owner_type==="merchant"),[]);
    assert.equal((await db.one("SELECT status FROM settlement_entries WHERE id='old-1'")).status,"paid_mock");
  }
});

test("A07 task event and locked trip use the new runner revision", async t => {
  const { api, db, order, trip } = await fixture(t);
  const old = await paidBatch(order,1);
  await api(admin,root+"rates",{ expectedRevision: 1,channel:hot,rates:[180,260,330,400,450],reason});
  const ids = await paidBatch(order,1);
  const quote = id => db.one(`SELECT pricing_revision,quoted_reward_fen,(payload->>'quotedRewardFen')::int event
    FROM delivery_tasks JOIN outbox_events ON aggregate_id=id WHERE order_id=$1 AND event_type='delivery.task_opened'`,[id]);
  assert.deepEqual(await quote(old[0]),{pricing_revision:1,quoted_reward_fen:150,event:150});
  assert.deepEqual(await quote(ids[0]),{pricing_revision:2,quoted_reward_fen:180,event:180});
  const done = await trip(hot,ids);
  assert.deepEqual([done.status,done.pricing_revision,done.reward_fen],["completed",2,180]);
});

async function waitForBlock(tx, locktype) {
  for (let i=0;i<300;i++) {
    if (await tx.one(`SELECT pid FROM pg_locks WHERE NOT granted AND locktype=$1
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) LIMIT 1`,[locktype])) return;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail("no waiter for "+locktype);
}

for (const revoke of [false,true]) test("A07 approval waits for "+(revoke?"revocation":"price before order lock"),async t=>{
  const {db,api,order,trip} = await fixture(t);
  const ids = await paidBatch(order,1);
  await trip(hot,ids);
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
  let approval;
  await db.withTransaction(async tx=>{
    if (revoke) await tx.query("UPDATE user_roles SET active=false WHERE id='demo_adm_demo'");
    else await tx.query("SELECT pg_advisory_xact_lock(404,708)");
    approval = api(admin,"/admin/refunds/"+r.refundId+"/approve",{reason,refundFen:100},revoke?403:200);
    await waitForBlock(tx,revoke?"transactionid":"advisory");
    if (!revoke) {
      await tx.query("SELECT id FROM orders FOR UPDATE NOWAIT");
      await tx.query("INSERT INTO agreed_prices(sku_id,revision,price_fen,changed_by) VALUES('sku_hot_a_800',1,307,'adm_demo')");
      await tx.query("SELECT price_store(id) FROM merchant_orders");
    }
  });
  await approval;
  const refund = await db.one("SELECT status,amount_fen FROM refunds");
  assert.deepEqual(refund,revoke?{status:"pending",amount_fen:r.amountFen}:{status:"succeeded",amount_fen:100});
  assert.equal((await db.one("SELECT payment_status FROM orders")).payment_status,revoke?"refund_pending":"partially_refunded");
  assert.deepEqual(await db.many("SELECT amount_fen FROM settlement_entries WHERE entry_type='goods_payable'"),revoke?[]:[{amount_fen:"614"}]);
});

test("A07 revoked session cannot replay an approved refund", async t => {
  const { db, order, api, trip } = await fixture(t);
  const ids = await paidBatch(order,1);
  await trip(hot,ids);
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
  const service = createOrderPersistence({db});
  const input = {...await require("./admin_session")(db),requestId:uuid(),key:uuid(),hash:"a".repeat(64)};
  const approve = () => service.operation(input,"approve",r.refundId,reason,input.userId);
  const first = await approve();
  assert.deepEqual(await approve(),{...JSON.parse(JSON.stringify(first)),replayed:true});
  await db.query("UPDATE sessions SET revoked_at=now() WHERE role_id=$1",[input.auth.roleId]);
  await assert.rejects(approve(),{code:"FORBIDDEN"});
});

for (const kind of ["unfinished","mismatch","duplicate"]) test("A07 legacy runner " + kind, async t => {
  const { db, api } = await fixture(t,true);
  // Recreate pre-0006 trips without invoking the newer automatic posting trigger.
  await db.withTransaction(async tx => {
    await tx.query("ALTER TABLE runner_trips DISABLE TRIGGER finance_trip");
    await tx.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status,locked_at)
      VALUES('legacy','run_demo_001','campus_demo','hot_food',1,150,1,$1,now())`,
      [kind==="unfinished"?"open":"completed"]);
    await tx.query("ALTER TABLE runner_trips ENABLE TRIGGER finance_trip");
  });
  const ids = kind==="duplicate"?["one","two"]:["one"];
  for (const id of ids) await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,
    counterparty_type,counterparty_id,entry_type,amount_fen,settlement_key,status)
    VALUES($1,'trip','legacy','hot_food','runner','run_demo_001','runner_payable',$2,$1,'recorded')`,
    [id,kind==="mismatch"?151:150]);
  await upgradeIdentity(db);
  for (const entryId of ids) {
    assert.equal((await db.one("SELECT frozen FROM finance_holds WHERE entry_id=$1",[entryId])).frozen,true);
    await api(admin,root+"hold",{entryId,frozen:false,reason},409);
  }
  await db.query("DELETE FROM finance_holds");
  const { week } = await db.one("SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text week");
  assertNoDailyPayable(await todayReport(db,api),"runner","runner_payable");
  assert.deepEqual((await api(admin,root+"generate",{week,reason})).items,[]);
});

for (const stage of ["assigned","picked_up","delivering","exception"]) test("A07 full refund of "+stage+" order opens locked trip review and audits default amount", async t => {
  const { db, api, order, ledger } = await fixture(t);
  const ids = await paidBatch(order,3);
  await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
    VALUES('batch','run_demo_001','campus_demo','hot_food',1,1,1,'open')`);
  await db.query("UPDATE delivery_tasks SET trip_id='batch',runner_id='run_demo_001',status='assigned' WHERE order_id=ANY($1)",[ids]);
  const locked = await db.one("UPDATE runner_trips SET status='locked' RETURNING locked_tasks,reward_fen");
  assert.equal(locked.reward_fen,330);
  await db.query("UPDATE delivery_tasks SET status=$1 WHERE order_id=$2",[stage,ids[0]]);
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
  await api(admin,"/admin/refunds/"+r.refundId+"/approve",{reason});
  const audit = await db.one("SELECT refund_amounts FROM audit_logs WHERE action='refund.approve' AND business_id=$1",[r.refundId]);
  assert.deepEqual(audit.refund_amounts,{requestedFen:1700,approvedFen:1700,deltaFen:0});
  assert.deepEqual(await db.one("SELECT locked_tasks,reward_fen FROM runner_trips WHERE status='exception'"),locked);
  assert.deepEqual((await ledger()).exceptions.map(x=>x.id),["batch"]);
  assert.equal((await db.one("SELECT status FROM delivery_tasks WHERE order_id=$1",[ids[0]])).status,"cancelled");
  await api(admin,root+"resolve",{tripId:"batch",approvedFen:301,reason},409);
  for (const status of ["picked_up","delivering","delivered"]) {
    const changed = await db.many("UPDATE delivery_tasks SET status=$1 WHERE order_id=ANY($2) RETURNING id",[status,ids.slice(1)]);
    assert.equal(changed.length,2);
  }
  await api(admin,root+"resolve",{tripId:"batch",approvedFen:301,reason});
  assert.deepEqual(await db.many("SELECT amount_fen FROM finance_available WHERE available AND entry_type='runner_payable'"),[{amount_fen:"301"}]);
});

async function todayReport(db,api) {
  const { day } = await db.one("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day");
  return api(admin,root+"daily?date="+day);
}

function assertNoDailyPayable(report,party,category) {
  assert.deepEqual(report.items.filter(x=>x.category===category),[]);
  assert.deepEqual(report.counterparties.filter(x=>x.counterparty_type===party),[]);
}

for (const kind of ["orphan","duplicate","duplicateSmall","over","party","channel","valid"]) test("A07 legacy reversal "+kind, async t => {
  const { db,api,order } = await fixture(t,true);
  await paidBatch(order,1);
  async function post(id,type,amount,status,party=false,channel=false) {
    await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,
      counterparty_type,counterparty_id,entry_type,amount_fen,settlement_key,status)
      SELECT $1,'merchant_order',id,CASE WHEN $6 THEN 'convenience' ELSE channel END,
      'merchant',CASE WHEN $5 THEN 'other' ELSE merchant_id END,$2,$3,$1,$4 FROM merchant_orders`,
      [id,type,amount,status,party,channel]);
  }
  if (kind!=="orphan") await post("credit","goods_payable",614,"paid_mock");
  const ids = kind.startsWith("duplicate")?["debit","copy"]:["debit"];
  for (const id of ids)
    await post(id,"reversal",kind==="duplicateSmall"?(id==="copy"?-200:-100):kind==="over"?-615:-614,"recorded",kind==="party",kind==="channel");
  await upgradeIdentity(db);
  const { week } = await db.one("SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text week");
  const generate = async () => (await api(admin,root+"generate",{week,reason})).items;
  if (kind==="valid") {
    assert.deepEqual((await generate()).map(x=>x.total_fen),["-614"]);
    return;
  }
  for (const entryId of ids) {
    assert.equal((await db.one("SELECT frozen FROM finance_holds WHERE entry_id=$1",[entryId])).frozen,true);
    await api(admin,root+"hold",{entryId,frozen:false,reason},409);
  }
  await db.query("DELETE FROM finance_holds");
  assert.deepEqual(await generate(),[]);
  const daily = await todayReport(db,api);
  if (kind==="orphan") assertNoDailyPayable(daily,"merchant","goods_payable");
  else {
    assert.deepEqual(daily.items.filter(x=>x.category==="goods_payable").map(x=>x.amount_fen),["614"]);
    assert.deepEqual(daily.counterparties.map(x=>x.amount_fen),["614"]);
  }
});

for (const mode of ["undelivered","partial","exception","negative","wrongChannel","clawback","paidDebit","voidDebit"])
test("A07 historical merchant evidence "+mode, async t => {
  const { db,api,order,trip } = await fixture(t,true);
  const ids = await paidBatch(order,1);
  if (mode!=="undelivered") await trip(hot,ids);
  if (mode==="exception") await db.query("UPDATE orders SET fulfillment_status='exception'");
  async function post(type,amount,status) {
    await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,
      counterparty_type,counterparty_id,entry_type,amount_fen,settlement_key,status)
      SELECT $1,'merchant_order',id,$2,'merchant',merchant_id,$1,$3,$1,$4 FROM merchant_orders`,
      [type,mode==="wrongChannel"?"convenience":hot,amount,status]);
  }
  const clawback = ["clawback","paidDebit"].includes(mode);
  await post("goods_payable",mode==="negative"?-614:614,clawback?"paid_mock":"recorded");
  const invalid = ["negative","wrongChannel"].includes(mode);
  if (!invalid) await post("reversal",-100,mode==="voidDebit"?"void":mode==="paidDebit"?"paid_mock":"recorded");
  await upgradeIdentity(db);
  if (invalid) {
    await api(admin,root+"hold",{entryId:"goods_payable",frozen:false,reason},409);
    await db.query("DELETE FROM finance_holds");
    assertNoDailyPayable(await todayReport(db,api),"merchant","goods_payable");
  }
  if (mode==="partial" || clawback) {
    const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
    await api(admin,"/admin/refunds/"+r.refundId+"/approve",mode==="partial"?{reason,refundFen:100}:{reason});
  }
  const { week } = await db.one("SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text week");
  const generate = async () => (await api(admin,root+"generate",{week,reason})).items.filter(x=>x.owner_type==="merchant");
  if (mode==="voidDebit") {
    const [sheet] = await generate();
    assert.equal(sheet.total_fen,"614");
    for (const status of ["approved","settled_mock"]) await api(admin,root+"review",{sheetId:sheet.id,status,reason});
    assert.equal((await generate())[0].id,sheet.id);
  } else if (clawback) {
    assert.deepEqual(await db.many("SELECT amount_fen FROM report_entries WHERE entry_type='reversal' ORDER BY amount_fen"),
      [{amount_fen:"-514"},{amount_fen:"-100"}]);
    assert.equal((await todayReport(db,api)).counterparties.find(x=>x.counterparty_type==="merchant").amount_fen,"0");
    const [sheet] = await generate();
    assert.equal(sheet.total_fen,mode==="paidDebit"?"-514":"-614");
    if (mode==="paidDebit") assert.deepEqual(await db.many(
      "SELECT amount_fen FROM finance_lines JOIN settlement_entries ON entry_id=id WHERE sheet_id=$1",[sheet.id]),
      [{amount_fen:"-514"}]);
    for (const status of ["approved","settled_mock"]) await api(admin,root+"review",{sheetId:sheet.id,status,reason});
  } else {
    assert.deepEqual(await generate(),[]);
    if (mode==="undelivered") {
      await trip(hot,ids);
      assert.deepEqual((await generate()).map(x=>x.total_fen),["514"]);
    }
  }
});

for (const change of ["status='exception'","runner_id='run_demo_002'","channel='convenience'","trip_id=NULL"])
test("A07 legacy trip task mismatch "+change, async t => {
  const { db,api,order,trip } = await fixture(t,true);
  const ids = await paidBatch(order,2);
  await trip(hot,ids);
  await db.withTransaction(async tx => {
    await tx.query("ALTER TABLE delivery_tasks DISABLE TRIGGER protect_trip_tasks");
    await tx.query("UPDATE delivery_tasks SET "+change+" WHERE order_id=$1",[ids[0]]);
    await tx.query("ALTER TABLE delivery_tasks ENABLE TRIGGER protect_trip_tasks");
  });
  await upgradeIdentity(db);
  assertNoDailyPayable(await todayReport(db,api),"runner","runner_payable");
  assert.deepEqual(await db.many("SELECT frozen FROM finance_holds JOIN settlement_entries ON entry_id=id WHERE entry_type='runner_payable'"),[{frozen:true}]);
});

for (const pending of [false,true]) test("A07 completed batch survives full refund, pending="+pending, async t => {
  const { db,api,order,trip,config } = await fixture(t);
  await config();
  const ids = await paidBatch(order,2);
  await trip(hot,ids);
  const { week } = await db.one("SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text week");
  const generate = async () => (await api(admin,root+"generate",{week,reason})).items.find(s=>s.owner_type==="runner");
  const prior = pending && await generate();
  const r = await api(buyer,"/orders/"+ids[0]+"/refund",{reason});
  await api(admin,"/admin/refunds/"+r.refundId+"/approve",{reason});
  assert.equal((await db.one("SELECT payment_status FROM orders WHERE id=$1",[ids[0]])).payment_status,"refunded");
  const sheet = await generate();
  if (pending) assert.equal(sheet.id,prior.id);
  assert.equal(sheet.total_fen,"260");
  for (const status of ["approved","settled_mock"]) {
    assert.equal((await todayReport(db,api)).counterparties.find(x=>x.counterparty_type==="runner").amount_fen,"260");
    await api(admin,root+"review",{sheetId:sheet.id,status,reason});
  }
});

test("A07 weekly whitelist applies to generation, approval and mock payment", async t => {
  const { db,api,order,trip,config } = await fixture(t);
  await config();
  await trip(hot,await paidBatch(order,1));
  await db.query(`INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,
    counterparty_type,counterparty_id,entry_type,amount_fen,settlement_key,status)
    SELECT party||kind,'merchant_order',id,channel,party,
      CASE WHEN party='merchant' THEN merchant_id ELSE 'run_demo_001' END,
      kind,300,party||kind,'recorded' FROM merchant_orders
    CROSS JOIN unnest(ARRAY['merchant','runner']) party
    CROSS JOIN unnest(ARRAY['delivery_fee_income','product_income','membership_income','refund','discount','compensation']) kind`);
  const { week } = await db.one("SELECT date_trunc('week',now() AT TIME ZONE 'Asia/Shanghai')::date::text week");
  const { items } = await api(admin,root+"generate",{week,reason});
  assert.deepEqual(items.map(s=>s.total_fen).sort(),["150","614"]);
  const merchant = items.find(s=>s.owner_type==="merchant").id;
  const rider = items.find(s=>s.owner_type==="runner").id;
  const review = (sheetId,status,code) => api(admin,root+"review",{sheetId,status,reason},code);
  await review(rider,"approved");
  await db.query("INSERT INTO finance_lines VALUES ('merchantdelivery_fee_income',$1),('runnerrefund',$2)",[merchant,rider]);
  await review(merchant,"approved",409);
  await review(rider,"settled_mock",409);
});

for (const expand of [false, true]) {
  test("A09 B4 claim pricing for " + (expand ? "one order expanded to three" : "three orders at once"), async t => {
    const { db, order } = await fixture(t);
    const ids = await paidBatch(order, 3);
    await db.query(`INSERT INTO runner_trips(id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
      VALUES('batch','run_demo_001','campus_demo','hot_food',1,$1,1,'open')`, [expand ? 150 : 1]);
    const assign = orders => db.query(`UPDATE delivery_tasks SET trip_id='batch',runner_id='run_demo_001',
      status='assigned' WHERE order_id=ANY($1)`, [orders]);
    const claims = () => db.many(`SELECT payload FROM outbox_events
      WHERE event_type='delivery.claimed' AND payload->>'tripId'='batch'`);
    if (expand) {
      await assign(ids.slice(0, 1));
      const first = await claims();
      assert.equal(first.length, 1);
      assert.equal(first[0].payload.tripOrderCount, 1);
      assert.equal(first[0].payload.rewardFen, 150);
    }
    await assign(ids.slice(expand ? 1 : 0));
    const locked = await db.one(`UPDATE runner_trips SET status='locked' WHERE id='batch'
      RETURNING status,order_count,reward_fen`);
    assert.deepEqual(locked, { status: "locked", order_count: 3, reward_fen: 330 });
    const events = await claims();
    assert.equal(events.length, 3);
    assert.deepEqual(new Set(events.map(e => e.payload.orderId)), new Set(ids));
    for (const { payload } of events) {
      const original = expand && payload.orderId === ids[0];
      assert.equal(payload.tripOrderCount, original ? 1 : locked.order_count);
      assert.equal(payload.rewardFen, original ? 150 : locked.reward_fen);
    }
  });
}
