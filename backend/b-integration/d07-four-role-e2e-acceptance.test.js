'use strict';
/**
 * D07 Four-Role End-to-End Acceptance Suite (Customer / Merchant / Runner / Admin)
 * on real local isolated PostgreSQL 17.12 + simulated payment / WeCom / printer / voice adapters.
 *
 * Unverified (not tested here): WeChat DevTools, iOS/Android real devices,
 * real sandbox/live WeChat Pay, real WeCom enterprise app, real thermal printer hardware,
 * real voice call gateway.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { sandbox, user, tokens } = require('../b-notify/tests/helpers');
const { createConsumer } = require('../b-notify');
const { localOnly, simulationOnly } = require('../db/runtime');
const { assertMigrationIntegrity } = require('./migration_integrity');

const ROOT = path.resolve(__dirname, '../..');
const buyer = tokens.customer;

function stripIds(str) {
  return str
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'UUID')
    .replace(/\b(?:ord|mo|tsk|trp|pay|ref|ast|evt|req|job|mer|run|usr|mem|mp)_[0-9a-zA-Z_-]+/g, 'ID');
}

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_[a-z0-9_]+$/);
  const s = await setup(t);
  const { api, db, url } = s;
  const ctx = sandbox(t);
  const login = async (role, actorId) => (await api(null, '/auth/workbench', { role, actorId })).token;
  const admin = await login('admin', 'adm_demo');
  const merA = await login('merchant', 'mer_hot_a');
  const merB = await login('merchant', 'mer_hot_b');
  const merConv = await login('merchant', 'mer_conv');
  const runner = await login('runner', 'run_demo_001');
  const runner2 = await login('runner', 'run_demo_002');

  const tickets = [];
  const worker = createConsumer({
    origin: new URL(url()).origin,
    mode: 'lease',
    actorId: 'adm_demo',
    token: admin,
    file: ctx.file,
    directory: ctx.directory,
    pageSize: 50,
    simulatePrint(input) {
      if (input && input.ticket) tickets.push(input.ticket);
      return 'printed';
    },
  });
  const box = role => worker.inbox(ctx.handles[role]);
  async function sync() {
    for (let i = 0; i < 16; i++) {
      const r = await worker.sync();
      assert.equal(r.retry + r.conflict + r.dead, 0, JSON.stringify(r));
      if (!r.acked) return;
    }
    assert.fail('outbox did not drain');
  }

  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'd07-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined && opts.key !== null) {
      headers['idempotency-key'] = opts.key || randomUUID();
    }
    const res = await fetch(url() + p, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  }

  async function placePaid(items, channel = 'hot_food', noodleQty = 0, extra = {}) {
    const quote = await api(buyer, '/checkout/quote', {
      channel,
      addressId: 'addr_demo_001',
      items,
      noodleQty,
      ...extra,
    });
    const created = await api(buyer, '/orders', {
      quoteId: quote.quoteId,
      remark: 'D07全链路测试，寝室312',
      agreed: true,
    });
    ctx.directory.customers.set(created.orderId, user);
    ctx.directory.grants.set(created.orderId, {
      userId: user,
      authorized: true,
      grantId: 'grant_' + created.orderId,
    });
    const { paymentId } = await api(buyer, '/orders/' + created.orderId + '/pay', {
      payChannel: 'wechat_mock',
    });
    await api(buyer, '/mock/payments/' + paymentId + '/succeed', {});
    const { order_no: orderNo } = await db.one('SELECT order_no FROM orders WHERE id=$1', [created.orderId]);
    return { ...created, orderNo, quote, paymentId };
  }

  async function readyOrder(orderId) {
    const stores = await db.many(
      'SELECT id, merchant_id, kitchen_status, pickup_code FROM merchant_orders WHERE order_id=$1 ORDER BY id',
      [orderId],
    );
    for (const st of stores) {
      const tok = 'mock-merchant-' + st.merchant_id;
      if (st.kitchen_status === 'pending') {
        await api(tok, '/merchant/orders/' + st.id + '/accept', {});
      }
      const cur = await db.one('SELECT kitchen_status FROM merchant_orders WHERE id=$1', [st.id]);
      if (cur.kitchen_status === 'accepted') {
        await api(tok, '/merchant/orders/' + st.id + '/ready', {});
      }
    }
    const task = await db.one('SELECT id, channel FROM delivery_tasks WHERE order_id=$1', [orderId]);
    return { taskId: task.id, channel: task.channel, stores };
  }

  async function completeOrder(runnerToken, order, taskId) {
    const stores = await db.many(
      'SELECT id, pickup_code FROM merchant_orders WHERE order_id=$1 ORDER BY id',
      [order.orderId],
    );
    for (const st of stores) {
      await api(runnerToken, '/deliveries/' + taskId + '/pickup', {
        merchantOrderId: st.id,
        orderNo: order.orderNo,
      });
    }
    await api(runnerToken, '/deliveries/' + taskId + '/depart', {});
    const task = await api(runnerToken, '/deliveries/' + taskId);
    const up = await api(runnerToken, '/uploads/delivery-proof', {
      taskId,
      contentType: 'image/png',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });
    await api(
      runnerToken,
      '/deliveries/' + taskId + '/items/' + task.items[0].itemId + '/complete',
      { proofPhotoUrl: up.proofPhotoUrl },
    );
  }

  return {
    ...s, api, db, raw, login, admin, merA, merB, merConv, runner, runner2,
    tickets, box, sync, placePaid, readyOrder, completeOrder,
  };
}

test('D07-1: Hot Food 4-role full lifecycle (opt-in pass, cross-store, auto/manual accept, print, single trip, code verify, ledger/stats/audit, after-sales)', async t => {
  const f = await fixture(t);

  // 1. Default quote does NOT preselect pass (opt-in only)
  const items = [{ skuId: 'sku_hot_a_800', quantity: 1 }, { skuId: 'sku_hot_b_800', quantity: 1 }];
  const defaultQuote = await f.api(buyer, '/checkout/quote', {
    channel: 'hot_food',
    addressId: 'addr_demo_001',
    items,
  });
  assert.equal(defaultQuote.passFen, 0, 'pass must NOT be preselected by default');
  assert.equal(defaultQuote.deliveryFeeFen, 100, 'non-member hot_food delivery fee must be 100 fen');

  // 2. Merchant B switched to manual accept; customer opts in to Hot Food pass (399 fen) + cross-store order
  await f.api(f.merB, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');
  const order = await f.placePaid(items, 'hot_food', 0, { buyPass: true });
  assert.equal(order.quote.passFen, 399);
  assert.equal(order.quote.deliveryFeeFen, 0, 'Hot Food pass waives delivery fee');
  assert.equal(order.quote.totalFen, 1999);

  // 3. Drain outbox -> Merchant A auto-accepted & printed (no student PII, no Merchant B items), Admin notified
  await f.sync();
  assert.equal(f.tickets.length, 1);
  assert.match(f.tickets[0], /跨店测试 A/);
  assert.doesNotMatch(stripIds(f.tickets[0]), /跨店测试 B|roomNo|contactPhone/i); assert.match(f.tickets[0], /订单号  /);
  const adminMsgs = f.box('admin');
  assert.ok(adminMsgs.length >= 1, 'admin must receive immediate payment/membership notification');

  // 4. Merchant B manually accepts -> second ticket printed; both mark ready
  const [mA] = (await f.api(f.merA, '/merchant/orders')).items;
  const [mB] = (await f.api(f.merB, '/merchant/orders')).items;
  assert.equal(mA.kitchenStatus, 'accepted');
  assert.equal(mB.kitchenStatus, 'pending');
  assert.doesNotMatch(stripIds(JSON.stringify(mA)), /roomNo|bedLabel|contactName|contactPhone|312/i);

  await f.api(f.merB, '/merchant/orders/' + mB.merchantOrderId + '/accept', {});
  await f.sync();
  assert.equal(f.tickets.length, 2);
  assert.match(f.tickets[1], /跨店测试 B/);
  assert.doesNotMatch(stripIds(f.tickets[1]), /跨店测试 A|roomNo|contactPhone/i); assert.match(f.tickets[1], /订单号  /);

  await f.api(f.merA, '/merchant/orders/' + mA.merchantOrderId + '/ready', {});
  await f.api(f.merB, '/merchant/orders/' + mB.merchantOrderId + '/ready', {});
  await f.sync();

  // 5. Runner sees cross-store order as ONE customer parent order (merchantCount === 2), claims, picks up both stores (trip locks), delivers
  const pool = (await f.api(f.runner, '/deliveries/available')).items;
  assert.equal(pool.length, 1);
  assert.equal(pool[0].merchantCount, 2);
  const taskId = pool[0].taskId;
  const claimed = await f.api(f.runner, '/deliveries/' + taskId + '/claim', {});
  assert.equal(claimed.orderCount, 1);
  assert.equal(claimed.rewardFen, 150);

  const stores = await f.db.many(
    'SELECT id, pickup_code FROM merchant_orders WHERE order_id=$1 ORDER BY id',
    [order.orderId],
  );
  for (const st of stores) {
    await f.api(f.runner, '/deliveries/' + taskId + '/pickup', {
      merchantOrderId: st.id,
      orderNo: order.orderNo,
    });
  }
  const tripAfterPickup = await f.db.one('SELECT status, reward_fen FROM runner_trips WHERE id=$1', [claimed.tripId]);
  assert.equal(tripAfterPickup.status, 'locked');
  assert.equal(Number(tripAfterPickup.reward_fen), 150, 'Hot Food 1-order trip payout must be 150 fen');

  await f.api(f.runner, '/deliveries/' + taskId + '/depart', {});
  const taskDetail = await f.api(f.runner, '/deliveries/' + taskId);

  // Missing proof photo rejected
  const badCode = await f.raw(
    f.runner,
    '/deliveries/' + taskId + '/items/' + taskDetail.items[0].itemId + '/complete',
    {},
  );
  assert.equal(badCode.status, 400);

  // Valid proof photo succeeds
  const upHot = await f.api(f.runner, '/uploads/delivery-proof', {
    taskId,
    contentType: 'image/png',
    dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  });
  await f.api(
    f.runner,
    '/deliveries/' + taskId + '/items/' + taskDetail.items[0].itemId + '/complete',
    { proofPhotoUrl: upHot.proofPhotoUrl },
  );

  // 6. Verify settlement ledger, daily stats, weekly sheets, and admin audit
  const ledger = await f.api(f.admin, '/admin/finance/ledger');
  assert.ok(ledger.items.length >= 1, 'settlement ledger must contain entries');
  const today = new Date().toISOString().slice(0, 10);
  const daily = await f.api(f.admin, '/admin/finance/daily?date=' + today);
  assert.ok(daily, 'daily stats endpoint must return summary');
  const sheets = await f.api(f.admin, '/admin/finance/sheets');
  assert.ok(Array.isArray(sheets.items), 'weekly settlement sheets endpoint must respond');

  // 7. Post-delivery after-sales feedback + admin review
  const ticket = await f.api(buyer, '/orders/' + order.orderId + '/after-sales', {
    kind: 'missing_item',
    description: 'D07全链路漏餐反馈测试',
  });
  assert.ok(ticket.ticketId);
  const decided = await f.api(f.admin, '/admin/after-sales/' + ticket.ticketId + '/decision', {
    status: 'resolved',
    reason: 'D07管理员核实并补发处理',
  });
  assert.equal(decided.status, 'resolved');

  const audit = await f.api(f.admin, '/admin/audit');
  assert.ok(audit.items.length >= 1, 'admin audit logs must record after-sales decision');
});

test('D07-2: Convenience 4-role full lifecycle (750 minimum, pass + 5 free + 6th paid noodle, 5-order cap & 120/200/270/320/350 tiers, locked trip block, next trip, separate ledger)', async t => {
  const f = await fixture(t);

  // 1. Non-member below 750 fen minimum rejected; 750 fen incurs 50 fen delivery fee
  const belowMin = await f.raw(buyer, '/checkout/quote', {
    channel: 'convenience',
    addressId: 'addr_demo_001',
    items: [{ skuId: 'sku_conv_test_749', quantity: 1 }],
  });
  assert.equal(belowMin.status, 400, 'convenience order below 750 fen must be rejected for non-member');

  const normalQuote = await f.api(buyer, '/checkout/quote', {
    channel: 'convenience',
    addressId: 'addr_demo_001',
    items: [{ skuId: 'sku_conv_test_750', quantity: 1 }],
  });
  assert.equal(normalQuote.deliveryFeeFen, 50);
  assert.equal(normalQuote.passFen, 0);

  // 2. Opt-in Convenience pass (399 fen) + 6 instant noodles -> 5 free + 1 paid (100 fen), delivery fee 0
  const o1 = await f.placePaid(
    [{ skuId: 'shop-noodles::普通桶', quantity: 6 }],
    'convenience',
    6,
    { buyPass: true },
  );
  assert.equal(o1.quote.passFen, 399);
  assert.equal(o1.quote.deliveryFeeFen, 0);
  assert.equal(o1.quote.noodleFreeQty, 5);
  assert.equal(o1.quote.noodlePaidQty, 1);
  assert.equal(o1.quote.noodleServiceFeeFen, 100);

  await f.sync();
  assert.ok(f.tickets.length >= 1, 'convenience auto-accept must emit simulated kitchen ticket');
  assert.doesNotMatch(stripIds(f.tickets[0]), /roomNo|bedLabel|contactPhone/i); assert.match(f.tickets[0], /订单号  /);

  // 3. Create 5 more convenience orders (total 6) + 1 hot_food order to verify separate ledgers & 5-order cap
  const convOrders = [o1];
  for (let i = 0; i < 5; i++) {
    convOrders.push(await f.placePaid([{ skuId: 'sku_conv_test_750', quantity: 1 }], 'convenience'));
  }
  const readyConv = [];
  for (const o of convOrders) {
    readyConv.push({ ...o, ...(await f.readyOrder(o.orderId)) });
  }
  const hotExtra = await f.placePaid([{ skuId: 'sku_hot_test_1500', quantity: 1 }], 'hot_food');
  const readyHot = { ...hotExtra, ...(await f.readyOrder(hotExtra.orderId)) };

  // 4. Runner claims 5 convenience orders -> verify tiered payout 120/200/270/320/350 fen
  const expectedTiers = [120, 200, 270, 320, 350];
  let tripId = null;
  for (let i = 0; i < 5; i++) {
    const claimed = await f.api(f.runner, '/deliveries/' + readyConv[i].taskId + '/claim', {});
    tripId = claimed.tripId;
    assert.equal(claimed.orderCount, i + 1);
    assert.equal(claimed.rewardFen, expectedTiers[i], `tier ${i + 1} must be ${expectedTiers[i]} fen`);
  }

  // 6th convenience order exceeds 5-order cap -> rejected (409)
  const sixthClaim = await f.raw(f.runner, '/deliveries/' + readyConv[5].taskId + '/claim', {});
  assert.equal(sixthClaim.status, 409, '6th order must be rejected by 5-order cap');

  // 5. Pickup first order -> trip locks at 350 fen; cross-channel & forceNewTrip claims blocked (409)
  await f.api(f.runner, '/deliveries/' + readyConv[0].taskId + '/pickup', {
    merchantOrderId: readyConv[0].stores[0].id,
    orderNo: readyConv[0].orderNo,
  });
  const lockedTrip = await f.db.one('SELECT status, reward_fen FROM runner_trips WHERE id=$1', [tripId]);
  assert.equal(lockedTrip.status, 'locked');
  assert.equal(Number(lockedTrip.reward_fen), 350);

  const blockedForce = await f.raw(f.runner, '/deliveries/' + readyConv[5].taskId + '/claim', { forceNewTrip: true });
  assert.equal(blockedForce.status, 409, 'locked trip must block forceNewTrip');
  const blockedCross = await f.raw(f.runner, '/deliveries/' + readyHot.taskId + '/claim', {});
  assert.equal(blockedCross.status, 409, 'locked convenience trip must block hot_food claim');

  // 6. Complete all 5 convenience orders -> trip completes -> runner can now claim 6th order as a fresh trip
  for (let i = 0; i < 5; i++) {
    if (i > 0) {
      await f.api(f.runner, '/deliveries/' + readyConv[i].taskId + '/pickup', {
        merchantOrderId: readyConv[i].stores[0].id,
        orderNo: readyConv[i].orderNo,
      });
    }
    await f.api(f.runner, '/deliveries/' + readyConv[i].taskId + '/depart', {});
    const detail = await f.api(f.runner, '/deliveries/' + readyConv[i].taskId);
    const upC = await f.api(f.runner, '/uploads/delivery-proof', {
      taskId: readyConv[i].taskId,
      contentType: 'image/png',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });
    await f.api(
      f.runner,
      '/deliveries/' + readyConv[i].taskId + '/items/' + detail.items[0].itemId + '/complete',
      { proofPhotoUrl: upC.proofPhotoUrl },
    );
  }

  const nextTripClaim = await f.api(f.runner, '/deliveries/' + readyConv[5].taskId + '/claim', {});
  assert.notEqual(nextTripClaim.tripId, tripId, 'after completion runner starts a new trip');
  assert.equal(nextTripClaim.orderCount, 1);
  assert.equal(nextTripClaim.rewardFen, 120);

  // 7. Verify Hot Food and Convenience ledgers are tracked separately by channel
  const channels = await f.db.many(
    `SELECT channel, count(*)::int AS n FROM settlement_entries GROUP BY channel ORDER BY channel`,
  );
  const byChan = Object.fromEntries(channels.map(r => [r.channel, r.n]));
  assert.ok(byChan.convenience >= 1, 'convenience ledger entries must exist');
  assert.ok(byChan.hot_food >= 1, 'hot_food ledger entries must exist');
});

test('D07-3: pre-accept auto-refund and post-accept manual review with reverse ledger and no double refund', async t => {
  const f = await fixture(t);
  await f.api(f.merA, '/merchant/settings/accept-mode', { acceptMode: 'manual' }, 200, 'PATCH');

  // 1. Pre-accept cancellation -> auto-refund + reverse ledger entry
  const oPre = await f.placePaid([{ skuId: 'sku_hot_test_1500', quantity: 1 }], 'hot_food');
  const preRef = await f.api(buyer, '/orders/' + oPre.orderId + '/refund', { reason: 'D07接单前自动退款' });
  assert.equal(preRef.status, 'succeeded', 'pre-accept refund must auto-succeed');
  assert.equal((await f.api(f.runner, '/deliveries/available')).items.length, 0);

  const preLedger = await f.db.many(
    'SELECT entry_type, amount_fen FROM settlement_entries WHERE business_ref_id IN ($1, $2) ORDER BY created_at',
    [oPre.orderId, preRef.refundId],
  );
  assert.ok(preLedger.some(r => r.amount_fen < 0 || /refund|reversal/i.test(r.entry_type)), 'pre-accept auto-refund must write reverse ledger');

  // 2. Post-accept cancellation -> routes to admin review; merchant forbidden; admin approves once; repeat rejected (no double refund)
  const oPost = await f.placePaid([{ skuId: 'sku_hot_test_1500', quantity: 1 }], 'hot_food');
  const [mRow] = await f.db.many('SELECT id FROM merchant_orders WHERE order_id=$1', [oPost.orderId]);
  await f.api(f.merA, '/merchant/orders/' + mRow.id + '/accept', {});

  const postRef = await f.api(buyer, '/orders/' + oPost.orderId + '/refund', { reason: 'D07接单后人工审核退款' });
  assert.equal(postRef.status, 'pending_review', 'post-accept refund must require manual admin review');

  const merTry = await f.raw(f.merA, '/admin/refunds/' + postRef.refundId + '/approve', { reason: '越权测试' });
  assert.equal(merTry.status, 403, 'merchant must not approve refunds');

  const approved = await f.api(f.admin, '/admin/refunds/' + postRef.refundId + '/approve', { reason: 'D07管理员审核通过' });
  assert.equal(approved.status, 'succeeded');

  const ledgerCountBefore = (await f.db.one(
    'SELECT count(*)::int AS n FROM settlement_entries WHERE business_ref_id IN ($1, $2)',
    [oPost.orderId, postRef.refundId],
  )).n;
  const doubleApprove = await f.raw(f.admin, '/admin/refunds/' + postRef.refundId + '/approve', { reason: '重复审核幂等测试' });
  assert.ok([200, 409].includes(doubleApprove.status));
  const secondRefundReq = await f.raw(buyer, '/orders/' + oPost.orderId + '/refund', { reason: '重复发起退款测试' });
  assert.ok(
    [400, 409].includes(secondRefundReq.status) ||
      (secondRefundReq.status === 200 && secondRefundReq.json.data.refundId === postRef.refundId),
    'duplicate refund request must either reject or return the exact same refundId without creating a second refund',
  );

  const postLedger = await f.db.many(
    'SELECT entry_type, amount_fen FROM settlement_entries WHERE business_ref_id IN ($1, $2) ORDER BY created_at',
    [oPost.orderId, postRef.refundId],
  );
  assert.equal(postLedger.length, ledgerCountBefore, 'repeat approval must NOT post duplicate reverse ledger entries');
  assert.ok(postLedger.some(r => r.amount_fen < 0 || /refund|reversal/i.test(r.entry_type)), 'post-accept approved refund must write reverse ledger');
  const refundCount = await f.db.one("SELECT count(*)::int AS n FROM refunds WHERE order_id=$1 AND status='succeeded'", [oPost.orderId]);
  assert.equal(refundCount.n, 1, 'exactly one succeeded refund must exist');
});

test('D07-4: migrations 0001-0024 and protected files untouched, PROD_LOCKED active', () => {
  const mig = assertMigrationIntegrity({ root: ROOT, baselineRef: '5b5d503b3dcd49957f1df0c602632c69cfc39af8' });
  assert.equal(mig.baselineCount, 24);
  assert.equal(mig.currentCount, 28);
  assert.deepEqual(mig.addedFiles, ['0025_delivery_photo_and_messages.sql', '0026_workbench_accounts.sql', '0027_order_threads.sql', '0028_display_numbers.sql']);

  for (const rel of ['data/menu.js', 'AGENTS.md', 'docs/DEVELOPMENT_STANDARD.md']) {
    const diff = execFileSync('git', ['diff', '1b5ef96a99b207b07ae676cbdad440402b7b6350', '--', rel], { cwd: ROOT }).toString('utf8');
    assert.equal(diff, '', `protected file ${rel} must not differ from main`);
  }

  assert.throws(() => localOnly({ APP_ENV: 'prod' }), /PROD_LOCKED/);
  assert.throws(() => simulationOnly({ H404_LIVE_PAYMENT_ENABLED: '1' }), /INVALID_DEPLOY_CONFIG/);
});
