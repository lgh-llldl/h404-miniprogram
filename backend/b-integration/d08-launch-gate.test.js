'use strict';
/**
 * D08 Launch Gate & Go/No-Go Automated Invariant Checks.
 * Verifies migration & protected-file integrity, confirmed business rules in live PG,
 * PROD_LOCKED & secret hygiene, and handoff report completeness.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setup } = require('../db/tests/workbench_server');
const { localOnly, simulationOnly } = require('../db/runtime');
const deployConfig = require('../deploy/config');
const { assertMigrationIntegrity } = require('./migration_integrity');

const ROOT = path.resolve(__dirname, '../..');

test('D08-1: migration integrity vs feat/d01-customer-orders-aftersales (0001-0023 exact + 0024 additive) and protected files zero diff', () => {
  const mig = assertMigrationIntegrity({
    root: ROOT,
    baselineRef: '7a88486cc50d168c003bc3790fe63945541c0684',
  });
  assert.equal(mig.baselineCount, 23, 'D01 baseline must have 23 migrations (0001-0023)');
  assert.equal(mig.currentCount, 28, 'current repo must have 28 migrations (0001-0028)');
  assert.deepEqual(mig.addedFiles, ['0024_runner_multi_trip_policy.sql', '0025_delivery_photo_and_messages.sql', '0026_workbench_accounts.sql', '0027_order_threads.sql', '0028_display_numbers.sql']);

  for (const rel of ['data/menu.js', 'AGENTS.md', 'docs/DEVELOPMENT_STANDARD.md']) {
    const diff = execFileSync('git', ['diff', '1b5ef96a99b207b07ae676cbdad440402b7b6350', '--', rel], { cwd: ROOT }).toString('utf8');
    assert.equal(diff, '', `protected file ${rel} must have zero diff against main`);
  }
});

test('D08-2: confirmed business rules invariants enforced in live PostgreSQL 17.12', async t => {
  assert.match(process.env.H404_PG_TEST_DATABASE_URL || '', /@127\.0\.0\.1:\d+\/h404_pgtest_[a-z0-9_]+$/);
  const { db } = await setup(t);

  // 1. channel_pricing (latest revision per channel)
  const pricingRows = await db.many(`
    SELECT DISTINCT ON (channel)
      channel, min_subtotal_fen, delivery_fee_fen,
      member_min_subtotal_fen, member_delivery_fee_fen,
      member_price_fen, member_duration_seconds,
      allow_cross_merchant, noodle_free_uses_per_period,
      noodle_service_fee_fen, max_customer_orders_per_trip
    FROM channel_pricing
    ORDER BY channel, revision DESC
  `);
  const byChan = Object.fromEntries(pricingRows.map(r => [r.channel, r]));

  assert.equal(byChan.hot_food.min_subtotal_fen, 1500);
  assert.equal(byChan.hot_food.delivery_fee_fen, 100);
  assert.equal(byChan.hot_food.member_min_subtotal_fen, 0);
  assert.equal(byChan.hot_food.member_delivery_fee_fen, 0);
  assert.equal(byChan.hot_food.member_price_fen, 399);
  assert.equal(byChan.hot_food.member_duration_seconds, 2592000);
  assert.equal(byChan.hot_food.allow_cross_merchant, true);
  assert.equal(byChan.hot_food.max_customer_orders_per_trip, 5);

  assert.equal(byChan.convenience.min_subtotal_fen, 750);
  assert.equal(byChan.convenience.delivery_fee_fen, 50);
  assert.equal(byChan.convenience.member_min_subtotal_fen, 0);
  assert.equal(byChan.convenience.member_delivery_fee_fen, 0);
  assert.equal(byChan.convenience.member_price_fen, 399);
  assert.equal(byChan.convenience.member_duration_seconds, 2592000);
  assert.equal(byChan.convenience.noodle_free_uses_per_period, 5);
  assert.equal(byChan.convenience.noodle_service_fee_fen, 100);
  assert.equal(byChan.convenience.max_customer_orders_per_trip, 5);

  // 2. membership_plans
  const plans = await db.many('SELECT channel, price_fen, duration_seconds, auto_renew, noodle_free_uses_per_period FROM membership_plans ORDER BY channel');
  const planByChan = Object.fromEntries(plans.map(r => [r.channel, r]));
  assert.equal(planByChan.hot_food.price_fen, 399);
  assert.equal(planByChan.hot_food.duration_seconds, 2592000);
  assert.equal(planByChan.hot_food.auto_renew, false);
  assert.equal(planByChan.convenience.price_fen, 399);
  assert.equal(planByChan.convenience.duration_seconds, 2592000);
  assert.equal(planByChan.convenience.auto_renew, false);
  assert.equal(planByChan.convenience.noodle_free_uses_per_period, 5);

  // 3. runner_trip_fee_tiers (latest revision)
  const tiers = await db.many(`
    SELECT t.channel, t.order_count, t.reward_fen
    FROM runner_trip_fee_tiers t
    JOIN (
      SELECT channel, MAX(pricing_revision) AS rev
      FROM runner_trip_fee_tiers
      GROUP BY channel
    ) m ON m.channel = t.channel AND m.rev = t.pricing_revision
    ORDER BY t.channel, t.order_count ASC
  `);
  const hotTiers = tiers.filter(r => r.channel === 'hot_food').map(r => r.reward_fen);
  const convTiers = tiers.filter(r => r.channel === 'convenience').map(r => r.reward_fen);
  assert.deepEqual(hotTiers, [150, 260, 330, 400, 450]);
  assert.deepEqual(convTiers, [120, 200, 270, 320, 350]);

  // 4. runner_multi_trip_mode = 'single_active_trip'
  const policy = await db.one(`
    SELECT value_text FROM business_config
    WHERE config_key = 'runner_multi_trip_mode' AND scope_type = 'global'
    ORDER BY revision DESC LIMIT 1
  `);
  assert.equal(policy.value_text, 'single_active_trip');
});

test('D08-3: PROD_LOCKED blocks live production boot, live switches rejected, and zero real secrets in tracked files', () => {
  assert.throws(() => localOnly({ APP_ENV: 'prod' }), /PROD_LOCKED/);
  assert.throws(() => localOnly({ NODE_ENV: 'production' }), /PROD_LOCKED/);
  assert.throws(() => deployConfig.validate({ APP_ENV: 'prod' }), /PROD_LOCKED/);
  assert.throws(() => simulationOnly({ H404_LIVE_PAYMENT_ENABLED: '1' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_LIVE_SETTLEMENT: '1' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_PAYMENT_PROVIDER: 'wechat' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_PRINT_MODE: 'live' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_VOICE_MODE: 'live' }), /INVALID_DEPLOY_CONFIG/);
  assert.throws(() => simulationOnly({ H404_WECOM_MODE: 'live' }), /INVALID_DEPLOY_CONFIG/);

  // Scan all tracked files for real private keys / cloud tokens
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  const forbidden = [
    { name: 'PEM_PRIVATE_KEY', re: new RegExp('-----BEGIN ' + '(?:RSA |EC |OPENSSH )?PRIVATE KEY-----\\r?\\n[A-Za-z0-9+/=\\r\\n]{64,}') },
    { name: 'GITHUB_PAT', re: new RegExp('gh' + 'p_[A-Za-z0-9]{20,}') },
    { name: 'AWS_ACCESS_KEY', re: new RegExp('AK' + 'IA[0-9A-Z]{16}') },
    { name: 'OPENAI_KEY', re: new RegExp('sk-' + 'proj-[A-Za-z0-9_-]{20,}') },
    { name: 'SLACK_TOKEN', re: new RegExp('xox' + '[baprs]-[0-9A-Za-z-]{10,}') },
  ];
  const hits = [];
  for (const rel of tracked) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
    const content = fs.readFileSync(full, 'utf8');
    for (const rule of forbidden) {
      if (rule.re.test(content)) hits.push(`${rel}:${rule.name}`);
    }
  }
  assert.deepEqual(hits, [], 'tracked repository must contain zero real secrets/private keys');
});

test('D08-4: all stage handoff reports C02-C08, D01-D08, and D05_CLOSEOUT exist under docs/handoff/', () => {
  const required = [
    'C02_TEST_REPORT.md', 'C02_RESULTS.txt',
    'C03_TEST_REPORT.md', 'C03_RESULTS.txt',
    'C04_TEST_REPORT.md', 'C04_RESULTS.txt',
    'C05_TEST_REPORT.md', 'C05_RESULTS.txt',
    'C06_TEST_REPORT.md', 'C06_RESULTS.txt',
    'C07_TEST_REPORT.md', 'C07_RESULTS.txt',
    'C08_TEST_REPORT.md', 'C08_RESULTS.txt',
    'D01_TEST_REPORT.md', 'D01_RESULTS.txt',
    'D02_TEST_REPORT.md', 'D02_RESULTS.txt',
    'D03_TEST_REPORT.md', 'D03_RESULTS.txt',
    'D04_TEST_REPORT.md', 'D04_RESULTS.txt',
    'D05_TEST_REPORT.md', 'D05_RESULTS.txt',
    'D05_CLOSEOUT_REPORT.md', 'D05_CLOSEOUT_RESULTS.txt',
    'D06_TEST_REPORT.md', 'D06_RESULTS.txt',
    'D07_TEST_REPORT.md', 'D07_RESULTS.txt', 'D07_DEVICE_ACCEPTANCE_CHECKLIST.md',
    'D08_TEST_REPORT.md', 'D08_RESULTS.txt', 'D08_GO_NOGO_AND_CANARY_PLAN.md',
  ];
  const missing = required.filter(name => !fs.existsSync(path.join(ROOT, 'docs/handoff', name)));
  assert.deepEqual(missing, [], 'missing required handoff artifacts: ' + missing.join(', '));
});
