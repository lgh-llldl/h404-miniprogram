'use strict';
/**
 * D03 Admin Full Operational Workbench verification on real local isolated PostgreSQL 17.12
 * + simulated WeChat workbench miniprogram page runtime.
 * No WeChat DevTools / real device / real cloud / real payment / live payout.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setup } = require('../db/tests/workbench_server');
const { tokens } = require('../b-notify/tests/helpers');
const { assertMigrationIntegrity, withTempMigrationsCopy } = require('./migration_integrity');

const ROOT = path.resolve(__dirname, '../..');
const WB_ROOT = path.join(ROOT, 'backend/workbench/miniprogram');
const wbManager = require(path.join(WB_ROOT, 'session/manager.js'));

async function fixture(t) {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_d03$/);
  const s = await setup(t);
  const { api, db } = s;

  async function raw(token, p, body, opts = {}) {
    const headers = {
      'content-type': 'application/json',
      'x-request-id': 'd03-' + randomUUID(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    };
    if (body !== undefined && opts.key !== null) {
      headers['idempotency-key'] = opts.key || randomUUID();
    }
    const res = await fetch(s.url() + p, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      headers,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, json };
  }

  async function login(role, actorId) {
    return (await api(null, '/auth/workbench', { role, actorId })).token;
  }

  async function createPaidOrder(items, channel = 'hot_food') {
    const quote = await api(tokens.customer, '/checkout/quote', {
      channel,
      addressId: 'addr_demo_001',
      items,
    });
    const created = await api(tokens.customer, '/orders', {
      quoteId: quote.quoteId,
      remark: 'D03测试订单',
      agreed: true,
    });
    const { paymentId } = await api(tokens.customer, '/orders/' + created.orderId + '/pay', {
      payChannel: 'wechat_mock',
    });
    await api(tokens.customer, '/mock/payments/' + paymentId + '/succeed', {});
    return created;
  }

  return { ...s, api, db, raw, login, createPaidOrder };
}

function installWorkbenchWx(baseUrlOrFn, session, navLog = []) {
  const storage = new Map();
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: k => storage.delete(k),
    getStorageInfoSync: () => ({ keys: [...storage.keys()] }),
    navigateTo: e => { navLog.push(e.url); },
    reLaunch: e => { navLog.push(e.url); },
    stopPullDownRefresh: () => {},
    request(o) {
      const u = new URL(o.url);
      const base = typeof baseUrlOrFn === 'function' ? baseUrlOrFn() : baseUrlOrFn;
      const target = base + u.pathname.replace(/^\/api\/v1/, '') + u.search;
      fetch(target, {
        method: o.method,
        headers: o.header,
        body: o.method === 'POST' || o.method === 'PATCH' ? JSON.stringify(o.data || {}) : undefined,
      }).then(
        async r => {
          const data = await r.json();
          o.success({ statusCode: r.status, data });
        },
        err => o.fail({ errMsg: String(err) })
      );
    },
  };
  const sessionStore = require(path.join(WB_ROOT, 'session/session.js'));
  sessionStore.saveSession(sessionStore.createSession(session));
  return { storage, navLog };
}

function openWbPage(route) {
  let page;
  global.Page = def => { page = def; };
  const file = require.resolve(path.join(WB_ROOT, route));
  delete require.cache[file];
  require(file);
  delete global.Page;
  page.data = structuredClone(page.data);
  page.setData = function (u) { Object.assign(this.data, u); };
  page.onLoad();
  page.onShow();
  return page;
}

async function settle(fn, label = 'settle') {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail('did not settle: ' + label);
}

test('D03-1: admin overview loads real PG data and navigates to all 4 operational panels', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');
  const order = await f.createPaidOrder([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);
  await f.raw(tokens.customer, '/orders/' + order.orderId + '/after-sales', {
    kind: 'missing_item',
    description: '少了一双筷子',
  });

  const navLog = [];
  installWorkbenchWx(f.url(), {
    token: adminToken,
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: false,
  }, navLog);
  t.after(() => { wbManager.clearLocalSession(); delete global.wx; });

  const page = openWbPage('pages/admin/overview/index');
  await settle(() => !page.data.loading, 'overview load');
  assert.equal(page.data.loadError, '');
  assert.ok(page.data.summary.total >= 1);
  assert.ok(page.data.summary.paid >= 1);
  assert.equal(page.data.ops.loaded, true);
  assert.equal(page.data.ops.openAfterSales, 1);
  assert.ok(page.data.ops.activeMerchants >= 1);
  assert.ok(page.data.ops.activeRunners >= 1);

  for (const panel of page.data.panels) {
    page.onNavigate({ currentTarget: { dataset: { url: panel.url } } });
  }
  assert.deepEqual(navLog, [
    '/pages/admin/identities/index',
    '/pages/admin/rules/index',
    '/pages/admin/after-sales/index',
    '/pages/admin/settlement/index',
  ]);
});

test('D03-2: identity review/binding persists in PG, creates audit log, and revokes suspended runner session', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');
  const runnerToken = await f.login('runner', 'run_demo_001');

  // Verify runner initially has access
  const beforePool = await f.raw(runnerToken, '/runner/earnings');
  assert.equal(beforePool.status, 200);

  installWorkbenchWx(f.url(), {
    token: adminToken,
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: false,
  });
  t.after(() => { wbManager.clearLocalSession(); delete global.wx; });

  const page = openWbPage('pages/admin/identities/index');
  await settle(() => !page.data.loading, 'identities load');
  const runner = page.data.runners.find(r => r.id === 'run_demo_001');
  assert.ok(runner, 'runner run_demo_001 present');

  // Suspend runner via workbench page
  page.onReasonInput({ detail: { value: 'D03测试暂停跑腿员并回收会话' } });
  await page.onUpdateRunner({
    currentTarget: { dataset: { roleId: runner.role_id, version: runner.version, enabled: false } },
  });
  await settle(() => !page.data.saving && !page.data.loading, 'runner suspend');
  assert.equal(page.data.actionError, '');

  // Verify PG state & audit log
  const runnerRow = await f.db.one('SELECT status FROM runners WHERE id=$1', ['run_demo_001']);
  assert.equal(runnerRow.status, 'suspended');
  const audit = await f.db.one(
    "SELECT action, summary FROM audit_logs WHERE action='admin.runners' AND business_id=$1 ORDER BY created_at DESC LIMIT 1",
    [runner.role_id]
  );
  assert.equal(audit.summary, 'D03测试暂停跑腿员并回收会话');

  // Revoked runner session denied access on runner endpoint
  const afterPool = await f.raw(runnerToken, '/runner/earnings');
  assert.ok(afterPool.status === 401 || afterPool.status === 403, 'revoked runner denied: ' + afterPool.status);

  // Re-enable runner and verify new login works
  const updatedRunner = page.data.runners.find(r => r.id === 'run_demo_001');
  page.onReasonInput({ detail: { value: 'D03测试恢复跑腿员资格' } });
  await page.onUpdateRunner({
    currentTarget: { dataset: { roleId: updatedRunner.role_id, version: updatedRunner.version, enabled: true, orderCap: 4 } },
  });
  await settle(() => !page.data.saving && !page.data.loading, 'runner re-enable');
  const reEnabled = await f.db.one('SELECT status, order_cap FROM runners WHERE id=$1', ['run_demo_001']);
  assert.equal(reEnabled.status, 'active');
  assert.equal(reEnabled.order_cap, 4);
});

test('D03-3: config/rule update (timeout, phone escalation, runner rates) persists in PG with mandatory reason & audit', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');

  installWorkbenchWx(f.url(), {
    token: adminToken,
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: false,
  });
  t.after(() => { wbManager.clearLocalSession(); delete global.wx; });

  const page = openWbPage('pages/admin/rules/index');
  await settle(() => !page.data.loading, 'rules load');
  const initialRev = page.data.pricing.revision;

  // Missing reason rejected client-side
  await page.onSavePricing({});
  assert.match(page.data.actionError, /必填/);

  // Missing reason rejected server-side too
  const noReason = await f.raw(adminToken, '/admin/pricing', {
    channel: 'hot_food',
    expectedRevision: initialRev,
    changes: { timeoutMinutes: 6, phoneMinutes: 12 },
    reason: '   ',
  });
  assert.equal(noReason.status, 400);

  // Valid update via workbench page
  page.onFieldInput({ currentTarget: { dataset: { field: 'timeoutMinutesInput' } }, detail: { value: '6' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'phoneMinutesInput' } }, detail: { value: '12' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'reasonInput' } }, detail: { value: 'D03晚高峰调整超时与电话升级阈值' } });
  await page.onSavePricing({});
  await settle(() => !page.data.saving && !page.data.loading, 'save pricing');
  assert.equal(page.data.actionError, '');
  assert.equal(page.data.pricing.revision, initialRev + 1);
  assert.equal(page.data.pricing.timeoutMinutes, 6);
  assert.equal(page.data.pricing.phoneMinutes, 12);

  // Update runner tiered rates via workbench page
  const initialRateRev = page.data.rateRevision;
  page.onFieldInput({ currentTarget: { dataset: { field: 'ratesInput' } }, detail: { value: '160,270,340,410,460' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'reasonInput' } }, detail: { value: 'D03雨天补贴临时调价测试' } });
  await page.onSaveRates({});
  await settle(() => !page.data.saving && !page.data.loading, 'save rates');
  assert.equal(page.data.actionError, '');
  assert.equal(page.data.rateRevision, initialRateRev + 1);

  const audits = await f.db.many(
    "SELECT action, summary FROM audit_logs WHERE action IN ('admin.pricing', 'finance.rates') ORDER BY created_at DESC"
  );
  assert.ok(audits.some(a => a.action === 'admin.pricing' && a.summary === 'D03晚高峰调整超时与电话升级阈值'));
  assert.ok(audits.some(a => a.action === 'finance.rates' && a.summary === 'D03雨天补贴临时调价测试'));
});

test('D03-4: customer after-sales -> admin workbench resolves with Idempotency-Key -> PG & customer detail synced', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');
  const order = await f.createPaidOrder([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);

  const createdTicket = await f.raw(tokens.customer, '/orders/' + order.orderId + '/after-sales', {
    kind: 'missing_item',
    description: '少了一份配菜',
  });
  assert.equal(createdTicket.status, 200);
  const ticketId = createdTicket.json.data.ticketId;

  installWorkbenchWx(f.url(), {
    token: adminToken,
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: false,
  });
  t.after(() => { wbManager.clearLocalSession(); delete global.wx; });

  const page = openWbPage('pages/admin/after-sales/index');
  await settle(() => !page.data.loading, 'after-sales load');
  assert.ok(page.data.tickets.some(x => x.ticketId === ticketId && x.status === 'open'));

  // Transition open -> in_review
  page.onReasonInput({ detail: { value: '已联系商家核实少餐' } });
  await page.onDecideAfterSale({
    currentTarget: { dataset: { ticketId, status: 'in_review' } },
  });
  await settle(() => !page.data.saving && !page.data.loading, 'in_review');
  assert.equal(page.data.actionError, '');

  // Transition in_review -> resolved with explicit Idempotency-Key
  const resolveKey = 'd03-resolve-' + randomUUID();
  page.onReasonInput({ detail: { value: '商家已补送并获顾客确认' } });
  await page.onDecideAfterSale({
    currentTarget: { dataset: { ticketId, status: 'resolved', idempotencyKey: resolveKey } },
  });
  await settle(() => !page.data.saving && !page.data.loading, 'resolved');
  assert.equal(page.data.actionError, '');

  // Idempotent replay with same key succeeds cleanly
  const replay = await f.raw(adminToken, '/admin/after-sales/' + ticketId + '/decision', {
    status: 'resolved',
    reason: '商家已补送并获顾客确认',
  }, { key: resolveKey });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.data.status, 'resolved');

  // Repeat decision with new key after close returns 409 ORDER_STATE_CONFLICT
  const repeat = await f.raw(adminToken, '/admin/after-sales/' + ticketId + '/decision', {
    status: 'rejected',
    reason: '尝试重复修改已关闭工单',
  });
  assert.equal(repeat.status, 409);
  assert.equal(repeat.json.code, 'ORDER_STATE_CONFLICT');

  // Reflected in PG (closed_at set + audit log) and customer order detail
  const row = await f.db.one('SELECT status, closed_at FROM after_sales_tickets WHERE id=$1', [ticketId]);
  assert.equal(row.status, 'resolved');
  assert.ok(row.closed_at, 'closed_at set');
  const auditCount = await f.db.one(
    "SELECT count(*)::int AS n FROM audit_logs WHERE action='admin.after_sales' AND business_id=$1",
    [ticketId]
  );
  assert.equal(auditCount.n, 2);

  const custDetail = await f.raw(tokens.customer, '/orders/' + order.orderId);
  assert.equal(custDetail.status, 200);
  assert.equal(custDetail.json.data.afterSales[0].status, 'resolved');
  assert.ok(custDetail.json.data.afterSales[0].closedAt);
});

test('D03-5: refund approve & reject in admin workbench + H404_ADMIN_RBAC_SEPARATION=1 enforcement', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');

  // Create two orders; auto-accept puts kitchen_status='accepted' so customer refund enters manual review ('pending')
  const order1 = await f.createPaidOrder([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);
  const order2 = await f.createPaidOrder([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);

  const rf1 = await f.raw(tokens.customer, '/orders/' + order1.orderId + '/cancel', { reason: '已出餐后申请退款1' });
  const rf2 = await f.raw(tokens.customer, '/orders/' + order2.orderId + '/cancel', { reason: '已出餐后申请退款2' });
  assert.equal(rf1.status, 200);
  assert.equal(rf2.status, 200);
  assert.equal(rf1.json.data.status, 'pending_review');
  assert.equal(rf2.json.data.status, 'pending_review');
  const refundId1 = rf1.json.data.refundId;
  const refundId2 = rf2.json.data.refundId;

  installWorkbenchWx(() => f.url(), {
    token: adminToken,
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: false,
  });
  t.after(() => { wbManager.clearLocalSession(); delete global.wx; });

  // Enable RBAC separation: adm_demo has ops_admin ONLY -> must be denied refund:approve & refund:reject
  const prevFlag = process.env.H404_ADMIN_RBAC_SEPARATION;
  const prevMap = process.env.H404_ADMIN_SCOPE_MAP;
  t.after(() => {
    if (prevFlag === undefined) delete process.env.H404_ADMIN_RBAC_SEPARATION;
    else process.env.H404_ADMIN_RBAC_SEPARATION = prevFlag;
    if (prevMap === undefined) delete process.env.H404_ADMIN_SCOPE_MAP;
    else process.env.H404_ADMIN_SCOPE_MAP = prevMap;
  });

  const { user_id: adminUserId } = await f.db.one("SELECT user_id FROM user_roles WHERE role='admin' LIMIT 1");
  process.env.H404_ADMIN_RBAC_SEPARATION = '1';
  process.env.H404_ADMIN_SCOPE_MAP = JSON.stringify({ [adminUserId]: ['ops_admin'] });
  await f.restart();

  const page = openWbPage('pages/admin/after-sales/index');
  global.wx.showModal = options => {
    assert.match(options.content, /退款单 .+\n金额 .+\n原因 .+/);
    options.success({ confirm: true });
  };
  await settle(() => !page.data.loading, 'after-sales rbac load');
  page.onReasonInput({ detail: { value: 'ops管理员越权尝试批准退款' } });
  await page.onApproveRefund({ currentTarget: { dataset: { refundId: refundId1 } } });
  await settle(() => !page.data.saving, 'rbac deny settle');
  assert.match(page.data.actionError, /ADMIN_SCOPE_DENIED/);

  const deniedAudit = await f.db.one(
    "SELECT count(*)::int AS n FROM audit_logs WHERE action='admin.rbac_denied' AND business_id=$1",
    [refundId1]
  );
  assert.equal(deniedAudit.n, 1);

  // Grant finance_approver to adminUserId -> restart server -> approve refund1 and reject refund2
  process.env.H404_ADMIN_SCOPE_MAP = JSON.stringify({ [adminUserId]: ['ops_admin', 'finance_approver'] });
  await f.restart();

  const approveKey = 'd03-approve-' + randomUUID();
  page.onReasonInput({ detail: { value: '财务复核通过退款' } });
  await page.onApproveRefund({ currentTarget: { dataset: { refundId: refundId1, idempotencyKey: approveKey } } });
  await settle(() => !page.data.saving && !page.data.loading, 'approve refund1');
  assert.equal(page.data.actionError, '');

  // Idempotent retry of approve
  const approveReplay = await f.raw(adminToken, '/admin/refunds/' + refundId1 + '/approve', {
    reason: '财务复核通过退款',
  }, { key: approveKey });
  assert.equal(approveReplay.status, 200);
  assert.equal(approveReplay.json.data.status, 'succeeded');

  // Verify refund1 succeeded and reverse ledger entry recorded
  const rf1Row = await f.db.one('SELECT status FROM refunds WHERE id=$1', [refundId1]);
  assert.equal(rf1Row.status, 'succeeded');
  const refundLedger = await f.db.one(
    "SELECT count(*)::int AS n FROM settlement_entries WHERE entry_type='refund' AND business_ref_id=$1",
    [refundId1]
  );
  assert.equal(refundLedger.n, 1);

  // Reject refund2 via workbench page -> order2 returns to paid
  page.onReasonInput({ detail: { value: '核实已完整送达，驳回退款' } });
  await page.onRejectRefund({ currentTarget: { dataset: { refundId: refundId2 } } });
  await settle(() => !page.data.saving && !page.data.loading, 'reject refund2');
  assert.equal(page.data.actionError, '');

  const rf2Row = await f.db.one('SELECT status FROM refunds WHERE id=$1', [refundId2]);
  assert.equal(rf2Row.status, 'rejected');
  const ord2Row = await f.db.one('SELECT payment_status FROM orders WHERE id=$1', [order2.orderId]);
  assert.equal(ord2Row.payment_status, 'paid');
  const rejectAudit = await f.db.one(
    "SELECT summary FROM audit_logs WHERE action='refund.reject' AND business_id=$1",
    [refundId2]
  );
  assert.equal(rejectAudit.summary, '核实已完整送达，驳回退款');
});

test('D03-6: daily stats & weekly settlement view loads real PG figures without live payout', async t => {
  const f = await fixture(t);
  const adminToken = await f.login('admin', 'adm_demo');
  await f.createPaidOrder([{ skuId: 'sku_hot_test_1500', quantity: 1 }]);

  installWorkbenchWx(f.url(), {
    token: adminToken,
    role: 'admin',
    actorId: 'adm_demo',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    mock: false,
  });
  t.after(() => { wbManager.clearLocalSession(); delete global.wx; });

  const page = openWbPage('pages/admin/settlement/index');
  await settle(() => !page.data.loading, 'settlement load');
  assert.equal(page.data.loadError, '');
  assert.ok(page.data.dailyItems.length >= 1, 'daily stats loaded from PG');
  assert.ok(page.data.reconcile.ledgerCount >= 1, 'ledger entries loaded from PG');

  // Verify liveSettlement config switch still blocked (PROD_LOCKED / V1.4 guard)
  const liveTry = await f.raw(adminToken, '/admin/config/liveSettlement', {
    value: true,
    reason: 'test',
  }, { method: 'PATCH' });
  assert.equal(liveTry.status, 403);
});

test('D03-7: non-admin roles (customer, merchant, runner) strictly receive 403 on all admin operational endpoints', async t => {
  const f = await fixture(t);
  const merchantToken = await f.login('merchant', 'mer_hot_a');
  const runnerToken = await f.login('runner', 'run_demo_001');
  const nonAdmins = [
    ['customer', tokens.customer],
    ['merchant', merchantToken],
    ['runner', runnerToken],
  ];

  const endpoints = [
    ['GET', '/admin/orders'],
    ['GET', '/admin/merchants'],
    ['POST', '/admin/merchants', { id: 'mer_hot_a', expectedVersion: 1, businessStatus: 'paused', reason: 'x' }],
    ['GET', '/admin/staff'],
    ['GET', '/admin/runners'],
    ['GET', '/admin/pricing?channel=hot_food'],
    ['POST', '/admin/pricing', { channel: 'hot_food', expectedRevision: 1, changes: { timeoutMinutes: 6 }, reason: 'x' }],
    ['GET', '/admin/after-sales'],
    ['POST', '/admin/after-sales/ast_fake/decision', { status: 'resolved', reason: 'x' }],
    ['GET', '/admin/refunds'],
    ['POST', '/admin/refunds/rf_fake/approve', { reason: 'x' }],
    ['POST', '/admin/refunds/rf_fake/reject', { reason: 'x' }],
    ['GET', '/admin/finance/daily?date=2026-12-27'],
    ['GET', '/admin/finance/ledger'],
    ['GET', '/admin/finance/sheets'],
    ['GET', '/admin/audit'],
  ];

  for (const [role, token] of nonAdmins) {
    for (const [method, endpoint, body] of endpoints) {
      const res = await f.raw(token, endpoint, body, { method });
      assert.equal(res.status, 403, role + ' on ' + method + ' ' + endpoint + ' got ' + res.status);
    }
  }
});

test('D03-8: integrity check (migrations 0001-0023 unchanged, data/menu.js unchanged, PROD_LOCKED active)', async () => {
  const migCheck = assertMigrationIntegrity({
    root: ROOT,
    baselineRef: '7c03d5c21417811b1105ab6fb8a8a10234109c26',
  });
  assert.equal(migCheck.baselineCount, 23);
  assert.equal(migCheck.baselineMaxNum, 23);

  const diffProtected = execFileSync(
    'git',
    ['diff', '7c03d5c21417811b1105ab6fb8a8a10234109c26', '--', 'data/menu.js', 'AGENTS.md', 'docs/DEVELOPMENT_STANDARD.md'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  assert.equal(diffProtected.trim(), '', 'protected files must not change');

  const envSample = fs.readFileSync(path.join(ROOT, 'backend/deploy/env/prod.env.example'), 'utf8');
  assert.match(envSample, /H404_PAYMENT_PROVIDER=DISABLED/);
  assert.match(envSample, /H404_LIVE_PAYMENT_ENABLED=0/);
  assert.match(envSample, /H404_LIVE_SETTLEMENT=0/);
  const deployCfg = fs.readFileSync(path.join(ROOT, 'backend/deploy/config.js'), 'utf8');
  assert.match(deployCfg, /PROD_LOCKED/);
});

test('D03-9: migration integrity negative — tampering baseline migration content fails', () => {
  withTempMigrationsCopy(ROOT, tmpDir => {
    const target = path.join(tmpDir, '0001_init.sql');
    fs.appendFileSync(target, '\n-- tampered\n', 'utf8');
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7c03d5c21417811b1105ab6fb8a8a10234109c26',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_TAMPERED' }
    );
  });
});

test('D03-10: migration integrity negative — deleting baseline migration fails', () => {
  withTempMigrationsCopy(ROOT, tmpDir => {
    fs.unlinkSync(path.join(tmpDir, '0022_payment_callback_audit.sql'));
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7c03d5c21417811b1105ab6fb8a8a10234109c26',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_DELETED' }
    );
  });
});

test('D03-11: migration integrity negative — duplicate migration numbering fails', () => {
  withTempMigrationsCopy(ROOT, tmpDir => {
    fs.writeFileSync(path.join(tmpDir, '0023_duplicate_baseline.sql'), '-- dup\n', 'utf8');
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7c03d5c21417811b1105ab6fb8a8a10234109c26',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_DUPLICATE_NUMBER' }
    );
  });
  withTempMigrationsCopy(ROOT, tmpDir => {
    fs.writeFileSync(path.join(tmpDir, '0024_duplicate_incremental.sql'), '-- dup\n', 'utf8');
    assert.throws(
      () => assertMigrationIntegrity({
        root: ROOT,
        baselineRef: '7c03d5c21417811b1105ab6fb8a8a10234109c26',
        targetDir: tmpDir,
      }),
      { code: 'MIGRATION_DUPLICATE_NUMBER' }
    );
  });
});
