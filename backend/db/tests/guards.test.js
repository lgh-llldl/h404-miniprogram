"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { isolated, temporaryFiles } = require("./isolated");
const { migrate, status } = require("../migrate");
const { seed } = require("../seed");

// 隔离测试夹具，不依赖商品目录或真实服务。升级测试用相同数据先走 0001。
async function fixture(t, baselineOnly = false) {
  const { db, pool } = await isolated(t, { empty: baselineOnly });
  if (baselineOnly) await migrate(pool, await temporaryFiles(t));
  await seed(db);
  await db.query(`
    INSERT INTO addresses (id,user_id,campus_id,building_id,room_no,bed_label,status)
      VALUES ('addr','pg01_customer','pg01_campus','pg01_building','101','test','active');
    INSERT INTO merchants (id,campus_id,name,channel,business_status)
      VALUES ('store','pg01_campus','PG01','hot_food','open');
    INSERT INTO users (id,status) VALUES ('runner_user','active');
    INSERT INTO runners (id,user_id,campus_id,status)
      VALUES ('runner','runner_user','pg01_campus','active');
    INSERT INTO membership_purchases
      (id,purchase_no,user_id,plan_id,channel,price_fen,payment_status,membership_status,rule_version)
      VALUES ('mp','purchase','pg01_customer','plan_hot_food','hot_food',399,'unpaid','pending_payment',1);
    INSERT INTO quotes (id,user_id,channel,address_id,subtotal_fen,discount_fen,delivery_fee_fen,
      noodle_service_fee_fen,total_fen,minimum_subtotal_fen,member_active,merchant_count,pricing_revision,expires_at)
      VALUES ('q','pg01_customer','hot_food','addr',1500,0,100,0,1600,1500,false,1,1,now()+interval '1 minute');
    INSERT INTO orders (id,order_no,customer_id,campus_id,address_id,channel,quote_id,subtotal_fen,
      discount_fen,delivery_fee_fen,noodle_service_fee_fen,total_fen,pricing_revision,payment_status,fulfillment_status)
      VALUES ('o1','n1','pg01_customer','pg01_campus','addr','hot_food','q',1500,0,100,0,1600,1,'paid','paid'),
             ('o2','n2','pg01_customer','pg01_campus','addr','hot_food',NULL,1500,0,100,0,1600,1,'paid','paid');
    INSERT INTO merchant_orders
      (id,order_id,merchant_id,channel,pickup_code,kitchen_status,accept_mode_snapshot,accept_rule_version)
      VALUES ('mo1','o1','store','hot_food','A','accepted','auto',1),
             ('mo2','o2','store','hot_food','B','accepted','auto',1);
    INSERT INTO delivery_tasks (id,order_id,campus_id,channel,status,pricing_revision)
      VALUES ('t1','o1','pg01_campus','hot_food','unassigned',1),
             ('t2','o2','pg01_campus','hot_food','unassigned',1);
  `);
  return { db, pool };
}

function item(db, id, task, order = "o1", merchantOrder = "mo1") {
  return db.query(`INSERT INTO delivery_items
    (id,task_id,order_id,merchant_order_id,pickup_status,dropoff_status)
    VALUES ($1,$2,$3,$4,'pending','pending')`, [id, task, order, merchantOrder]);
}

test("PG01-01 先复现 0001 重派冲突，再带取消历史升级，重派后仍仅允许一个有效归属", async t => {
  const { db, pool } = await fixture(t, true);
  await item(db, "old", "t1");
  await db.withTransaction(async tx => {
    await tx.query("UPDATE delivery_items SET pickup_status='cancelled', dropoff_status='cancelled' WHERE id='old'");
    await tx.query("UPDATE delivery_tasks SET status='cancelled' WHERE id='t1'");
    await tx.query(`INSERT INTO delivery_tasks (id,order_id,campus_id,channel,status,pricing_revision)
      VALUES ('replacement','o1','pg01_campus','hot_food','unassigned',1)`);
  });
  await assert.rejects(item(db, "new", "replacement"),
    { code: "23505", constraint: "delivery_items_merchant_order_id_key" });
  const history = await db.one("SELECT * FROM delivery_items WHERE id='old'");
  assert.deepEqual((await migrate(pool)).slice(0, 2).map(x => x.status), ["applied", "migrated"]);
  await item(db, "new", "replacement");
  await assert.rejects(item(db, "duplicate", "replacement"),
    { code: "23505", constraint: "delivery_items_active_merchant_order" });
  await assert.rejects(db.query("UPDATE delivery_tasks SET status='unassigned' WHERE id='t1'"),
    { code: "23505", constraint: "delivery_tasks_one_active_per_order" });
  const before = await db.many("SELECT * FROM delivery_items ORDER BY id");
  assert.equal(before.length, 2);
  assert.deepEqual(before[1], { ...history, version: 1 });
  assert.ok((await migrate(pool)).every(x => x.status === "applied"));
  assert.deepEqual(await db.many("SELECT * FROM delivery_items ORDER BY id"), before);
});

async function attempts(db) {
  await db.query(`INSERT INTO payments
    (id,payment_no,channel_trade_no,order_id,membership_purchase_id,channel,amount_fen,status)
    VALUES ('a1','p1','c1','o1',NULL,'wechat_mock',1600,'pending'),
           ('a2','p2','c2','o1',NULL,'alipay_mock',1600,'failed'),
           ('b1','p3','c3',NULL,'mp','wechat_mock',399,'pending'),
           ('b2','p4','c4',NULL,'mp','alipay_mock',399,'failed')`);
}

async function openAttempts(db) {
  await db.query(`INSERT INTO payments
    (id,payment_no,channel_trade_no,order_id,membership_purchase_id,channel,amount_fen,status)
    VALUES ('a1','p1','c1','o1',NULL,'wechat_mock',1600,'pending'),
           ('a2','p2','c2','o1',NULL,'alipay_mock',1600,'pending'),
           ('b1','p3','c3',NULL,'mp','wechat_mock',399,'pending'),
           ('b2','p4','c4',NULL,'mp','alipay_mock',399,'pending')`);
}

test("PG01-03 同一业务单仅一笔未关闭支付，并发确认仅一笔成功，保留尝试与对账", async t => {
  const { db } = await fixture(t);
  await attempts(db);
  // main 的 0002 与 Mock 均只允许一笔未关闭支付，换渠道重试需先结束上一笔。
  await assert.rejects(db.query(`INSERT INTO payments
    (id,payment_no,channel_trade_no,order_id,membership_purchase_id,channel,amount_fen,status)
    VALUES ('a3','p5','c5','o1',NULL,'wechat_mock',1600,'pending')`),
    { code: "23505", constraint: "payments_one_order_charge" });
  await assert.rejects(db.query(`INSERT INTO payments
    (id,payment_no,channel_trade_no,order_id,membership_purchase_id,channel,amount_fen,status)
    VALUES ('b3','p6','c6',NULL,'mp','wechat_mock',399,'pending')`),
    { code: "23505", constraint: "payments_one_pass_charge" });
  for (const [ids, constraints] of [
    [["a1", "a2"], ["payments_one_order_charge", "payments_one_succeeded_order_idx"]],
    [["b1", "b2"], ["payments_one_pass_charge", "payments_one_succeeded_mp_idx"]]
  ]) {
    // 已关闭的尝试可以再次确认；两个独立事务都已开始后，才允许任一渠道提交成功状态。
    const ready = Promise.withResolvers();
    let started = 0;
    const runs = await Promise.allSettled(ids.map(id => db.withTransaction(async tx => {
      if (++started === 2) ready.resolve();
      await ready.promise;
      return tx.query("UPDATE payments SET status='succeeded',paid_at=now() WHERE id=$1", [id]);
    }).finally(ready.resolve)));
    assert.equal(started, 2);
    assert.equal(runs.filter(r => r.status === "fulfilled" && r.value.rowCount === 1).length, 1);
    const failure = runs.find(r => r.status === "rejected").reason;
    assert.equal(failure.code, "23505");
    assert.ok(constraints.includes(failure.constraint), failure.constraint);
  }
  const logged = await db.query(`INSERT INTO payment_reconciliations
    (id,payment_id,channel,channel_trade_no,expected_amount_fen,reported_amount_fen,result)
    SELECT 'r_'||id,id,channel,channel_trade_no,amount_fen,amount_fen,'duplicate'
    FROM payments WHERE status='failed'`);
  assert.equal(logged.rowCount, 2);
  assert.deepEqual(await db.many("SELECT status,count(*)::int AS n FROM payments GROUP BY status ORDER BY status"),
    [{ status: "failed", n: 2 }, { status: "succeeded", n: 2 }]);
});

test("PG01-03 main 0002 拒绝同一业务单重复未关闭支付，合并迁移整版回滚", async t => {
  const { db, pool } = await fixture(t, true);
  await openAttempts(db);
  const before = await db.many("SELECT * FROM payments ORDER BY id");
  await assert.rejects(migrate(pool), { code: "23505", constraint: "payments_one_order_charge" });
  assert.deepEqual((await status(pool)).map(x => x.status), ["applied", "pending", "pending", "pending", "pending", "pending", "pending", "pending", "pending", "pending"]);
  assert.deepEqual(await db.many("SELECT * FROM payments ORDER BY id"), before);
  assert.deepEqual(await db.one(`SELECT to_regclass('delivery_items_merchant_order_id_key') IS NOT NULL AS original,
    to_regclass('payments_one_succeeded_order_idx') IS NULL AS rolled_back`), { original: true, rolled_back: true });
});

test("PG01-03 0003 守卫在旧数据有重复成功支付时整版回滚，不清理业务数据", async t => {
  const { db, pool } = await fixture(t, true);
  await attempts(db);
  await db.query("UPDATE payments SET status='succeeded'");
  const before = await db.many("SELECT * FROM payments ORDER BY id");
  const dir = await temporaryFiles(t);
  await fs.copyFile(path.join(__dirname, "../migrations/0003_persistence_guards.sql"),
    path.join(dir, "0003_persistence_guards.sql"));
  await assert.rejects(migrate(pool, dir), { code: "23505", constraint: "payments_one_succeeded_order_idx" });
  assert.deepEqual((await status(pool, dir)).map(x => x.status), ["applied", "pending"]);
  assert.deepEqual(await db.many("SELECT * FROM payments ORDER BY id"), before);
  assert.equal((await db.one("SELECT to_regclass('payments_one_succeeded_order_idx') AS name")).name, null);
});

test("PG01-04 八个查询索引可用于对应的扫描或排序", async t => {
  const { db } = await isolated(t);
  const queries = {
    inventory_reservations_sku_status_idx: "inventory_reservations WHERE sku_id='s' AND status='confirmed'",
    inventory_reservations_expiry_idx: "inventory_reservations WHERE status='reserved' AND expires_at<=now() ORDER BY expires_at",
    notification_jobs_due_idx: "notification_jobs WHERE status='pending' AND next_attempt_at<=now() ORDER BY next_attempt_at",
    orders_quote_idx: "orders WHERE quote_id='q'",
    orders_campus_fulfillment_idx: "orders WHERE campus_id='c' AND fulfillment_status='paid' ORDER BY created_at DESC",
    refunds_order_idx: "refunds WHERE order_id='o'",
    refunds_membership_purchase_idx: "refunds WHERE membership_purchase_id='mp'",
    refunds_status_created_idx: "refunds WHERE status='pending' ORDER BY created_at"
  };
  await db.withTransaction(async tx => {
    // 在空测试表上只验证索引可用性，不据此推断大表性能。
    await tx.query("SET LOCAL enable_seqscan = off");
    for (const [index, query] of Object.entries(queries)) {
      const plan = await tx.one("EXPLAIN (FORMAT JSON) SELECT * FROM " + query);
      assert.ok(JSON.stringify(plan).includes('"' + index + '"'), index);
    }
  });
});

test("PG01-06 费率版本、任务状态与跑腿归属，保留契约中的单笔领取路径", async t => {
  const { db } = await fixture(t);
  for (const table of ["quotes", "orders", "delivery_tasks"]) {
    await assert.rejects(db.query("UPDATE " + table + " SET pricing_revision=99"),
      { code: "23503", constraint: table + "_pricing_fk" });
  }
  await db.query(`INSERT INTO runner_trips
    (id,runner_id,campus_id,channel,order_count,reward_fen,pricing_revision,status)
    VALUES ('trip','runner','pg01_campus','hot_food',1,150,1,'open')`);
  await assert.rejects(db.query("UPDATE runner_trips SET pricing_revision=99"),
    { code: "23503", constraint: "runner_trips_tier_fk" });
  const check = { code: "23514", constraint: "delivery_tasks_assignment_check" };
  for (const state of ["assigned", "picked_up", "delivering", "delivered"]) {
    await assert.rejects(db.query("UPDATE delivery_tasks SET status=$1 WHERE id='t1'", [state]), check);
  }
  await assert.rejects(db.query("UPDATE delivery_tasks SET runner_id='runner' WHERE id='t1'"), check);
  await assert.rejects(db.query("UPDATE delivery_tasks SET trip_id='trip' WHERE id='t1'"), check);
  const claim = `UPDATE delivery_tasks SET status='assigned', runner_id=$1, version=version+1
    WHERE id=$2 AND status='unassigned'`;
  assert.equal((await db.query(claim, ["runner", "t1"])).rowCount, 1);
  assert.equal((await db.query(claim, ["runner", "t1"])).rowCount, 0);
});

test("PG01-06 阻止配送明细串单、旧版本更新和同时加入两组，移除后可改组", async t => {
  const { db } = await fixture(t);
  await assert.rejects(item(db, "bad_task", "t2"), { code: "23503", constraint: "delivery_items_task_order_fk" });
  await assert.rejects(item(db, "bad_store", "t1", "o1", "mo2"),
    { code: "23503", constraint: "delivery_items_merchant_order_fk" });
  await item(db, "i", "t1");
  const bump = "UPDATE delivery_items SET version=version+1 WHERE id='i' AND version=1";
  assert.equal((await db.query(bump)).rowCount, 1);
  assert.equal((await db.query(bump)).rowCount, 0);
  await assert.rejects(db.query("UPDATE delivery_items SET version=0"), { code: "23514" });
  await db.query(`INSERT INTO delivery_groups (id,campus_id,channel,status,rule_version)
    VALUES ('g1','pg01_campus','hot_food','open',1),('g2','pg01_campus','hot_food','open',1)`);
  const join = group => db.query(`INSERT INTO delivery_groups_members (id,group_id,merchant_order_id,join_status)
    VALUES ($1,$1,'mo1','joined')`, [group]);
  await join("g1");
  await assert.rejects(join("g2"), { code: "23505", constraint: "delivery_groups_members_one_joined_idx" });
  await db.query("UPDATE delivery_groups_members SET join_status='removed' WHERE group_id='g1'");
  assert.equal((await join("g2")).rowCount, 1);
});

test("PG01-08 会员退款与商品退款分别可写，会员退款不能引用子单或商品行", async t => {
  const { db } = await fixture(t);
  await db.query(`
    INSERT INTO products (id,merchant_id,channel,category_id,category_name,name,status)
      VALUES ('prod','store','hot_food','cat','PG01','PG01','on_sale');
    INSERT INTO skus (id,product_id,sale_price_fen,inventory_mode,status)
      VALUES ('sku','prod',1500,'unlimited','on_sale');
    INSERT INTO order_items (id,order_id,merchant_order_id,merchant_id,sku_id,product_name_snapshot,
      unit_price_fen,quantity,line_subtotal_fen) VALUES ('oi','o1','mo1','store','sku','PG01',1500,1,1500);
    INSERT INTO refunds (id,refund_no,order_id,membership_purchase_id,merchant_order_id,order_item_id,
      amount_fen,reason,channel,status)
      VALUES ('r1','rn1','o1',NULL,'mo1','oi',1500,'test','wechat_mock','pending'),
             ('r2','rn2',NULL,'mp',NULL,NULL,399,'test','alipay_mock','pending')`);
  const check = { code: "23514", constraint: "refunds_membership_target_check" };
  await assert.rejects(db.query("UPDATE refunds SET merchant_order_id='mo1' WHERE id='r2'"), check);
  await assert.rejects(db.query("UPDATE refunds SET order_item_id='oi' WHERE id='r2'"), check);
});

test("A05 rejects historical orders referencing another customer's address", async t => {
  const { db, pool } = await fixture(t, true);
  await db.query("UPDATE orders SET customer_id='runner_user' WHERE id='o2'");
  await assert.rejects(migrate(pool), /Historical order address ownership mismatch/);
  const row = await db.one("SELECT to_jsonb(o) AS original FROM orders o WHERE id='o2'");
  assert.equal(row.original.customer_id, "runner_user");
  assert.equal(row.original.address_id, "addr");
  assert.equal("address_snapshot" in row.original, false);
});

test("A05 historical orders retain immutable migration provenance", async t => {
  const { db, pool } = await fixture(t, true);
  await migrate(pool);
  const row = await db.one("SELECT address_snapshot FROM orders WHERE id='o1'");
  assert.equal(row.address_snapshot.snapshotSource, "migration_backfill");
  assert.equal(row.address_snapshot.roomNo, "101");
  await assert.rejects(db.query("UPDATE orders SET address_snapshot='{}' WHERE id='o1'"), /immutable/);
});

test("A07 legacy order, purchase, payment and refund channels", async t => {
  const { db, pool } = await fixture(t,true);
  await attempts(db);
  await db.query(`INSERT INTO refunds(id,refund_no,order_id,amount_fen,reason,channel,status)
    VALUES('rf','rf','o1',100,'fixture','wechat_mock','pending');
    INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,counterparty_type,counterparty_id,
      entry_type,amount_fen,settlement_key,status)
    SELECT ref,kind,ref,'platform','H404','refund',-100,ref,'recorded'
    FROM (VALUES ('order','o1'),('membership_purchase','mp'),('payment','a1'),('payment','b1'),('refund','rf')) v(kind,ref)`);
  await migrate(pool);
  assert.equal((await db.many("SELECT FROM settlement_entries WHERE channel='hot_food'")).length,5);
});
