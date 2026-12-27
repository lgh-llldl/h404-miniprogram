#!/usr/bin/env node
"use strict";

const { filesIn, migrate } = require("../migrate");

const REQUIRED_TABLES = [
  "users", "user_roles", "campuses", "buildings", "addresses",
  "merchants", "merchant_members", "runners", "products", "skus",
  "inventory_reservations", "business_config", "membership_plans",
  "membership_purchases", "memberships", "entitlement_ledger", "channel_pricing",
  "orders", "order_items", "merchant_orders", "payments", "refunds",
  "delivery_groups", "delivery_tasks", "delivery_items", "settlement_entries",
  "status_history", "outbox_events", "idempotency_keys", "runner_trips",
  "runner_trip_fee_tiers", "payment_reconciliations", "refund_reconciliations",
  "feature_gates"
];

const REQUIRED_SNIPPETS = [
  "min_subtotal_fen INTEGER NOT NULL",
  "delivery_fee_fen INTEGER NOT NULL",
  "sale_price_fen INTEGER NOT NULL",
  "accept_mode TEXT NOT NULL DEFAULT 'auto'",
  "wechat_mock",
  "alipay_mock",
  "CHECK (mock = TRUE)",
  "CHECK (live_payout = FALSE)",
  "CHECK (auto_renew = FALSE)",
  "member_duration_seconds = 2592000",
  "order_count BETWEEN 1 AND 5",
  "delivery_tasks_one_active_per_order",
  "memberships_one_open_per_channel",
  "dedupe_key TEXT NOT NULL UNIQUE",
  "('price_hot_food_r1', 'hot_food', 1, 1500, 100",
  "('price_convenience_r1', 'convenience', 1, 750, 50",
  "('hot_food', 1, 1, 150)",
  "('convenience', 1, 5, 350)",
  "live_payment', FALSE",
  "production_publish', FALSE"
];

// main 的双会员迁移与 A01 的持久化守卫都必须保留。两组检查取并集，
// 不因同一文件的机械冲突牺牲任一侧的保护。
const COMBINED_SNIPPETS = [
  "quotes_pass_leg", "membership_one_pending_purchase", "payments_has_target",
  "payments_one_order_charge", "payments_one_pass_charge", "check_mock_payment_legs",
  "refunds_by_payment", "check_noodle_posting", "noodle_balance"
];

const PERSISTENCE_SNIPPETS = [
  "DROP CONSTRAINT delivery_items_merchant_order_id_key",
  "payments_one_succeeded_order_idx", "payments_one_succeeded_mp_idx",
  "delivery_items_task_order_fk", "delivery_items_merchant_order_fk",
  "refunds_membership_target_check"
];

function fail(message) {
  console.error("SQL CHECK FAIL:", message);
  process.exitCode = 1;
}

async function main() {
  const files = await filesIn();
  const baseline = files.find(file => file.version === "0001_init");
  const combined = files.find(file => file.version === "0002_combined_membership");
  const guards = files.find(file => file.version === "0003_persistence_guards");
  if (!baseline) fail("missing 0001_init");
  for (const needle of COMBINED_SNIPPETS) {
    if (!combined?.sql.includes(needle)) fail("missing combined payment protection " + needle);
  }
  for (const snippet of PERSISTENCE_SNIPPETS) {
    if (!guards?.sql.includes(snippet)) fail("missing 0003 guard: " + snippet);
  }

  const sql = baseline?.sql || "";
  const sqlNoComments = files.map(file => file.sql).join("\n").replace(/--.*$/gm, "");
  if (/CREATE TABLE\s+snapshot\b/i.test(sqlNoComments)) fail("forbidden snapshot table");
  if (/\b(REAL|DOUBLE PRECISION|FLOAT4|FLOAT8|MONEY|FLOAT)\b/i.test(sqlNoComments)) fail("floating or money type found");
  if (/price\s+(NUMERIC|DECIMAL)/i.test(sqlNoComments)) fail("decimal money column found");

  for (const table of REQUIRED_TABLES) {
    const re = new RegExp("CREATE TABLE\\s+" + table + "\\b", "i");
    if (!re.test(sql)) fail("missing table " + table);
  }
  for (const snippet of REQUIRED_SNIPPETS) {
    if (!sql.includes(snippet)) fail("missing required snippet: " + snippet);
  }

  // D01 additive migration (not in 0001 baseline)
  for (const snippet of ["CREATE TABLE after_sales_tickets", "after_sales_one_active_per_order"]) {
    if (!sqlNoComments.includes(snippet)) fail("missing D01 after-sales DDL: " + snippet);
  }

  // 0025 delivery photo proof & customer messages additive migration
  for (const snippet of ["CREATE TABLE delivery_proofs", "CREATE TABLE customer_messages", "delivery_proof_url"]) {
    if (!sqlNoComments.includes(snippet)) fail("missing 0025 photo/messages DDL: " + snippet);
  }

  const fenColumns = sql.match(/\b\w+_fen\b/g) || [];
  if (fenColumns.length < 20) fail("too few *_fen columns");

  if (process.exitCode) return;
  if (process.env.H404_PG_TEST_DATABASE_URL !== undefined) {
    // 显式配置测试库时必须实跑全部迁移，失败不降级。随机 schema 只清理本用例创建的对象。
    const { createTestSchema } = require("./isolated_schema");
    const { pool, db, close } = await createTestSchema();
    try {
      const applied = await migrate(pool);
      const gates = await db.one(`SELECT count(*)::int AS closed FROM feature_gates
        WHERE NOT enabled AND gate_key IN ('live_merchant_fulfillment', 'live_membership_billing',
          'live_payment', 'live_settlement', 'auto_voice_call', 'production_publish')`);
      if (gates.closed !== 6) fail("live feature gate missing or open");
      console.log("PostgreSQL applied", applied.map(row => row.version).join(", "));
    } finally {
      await close();
    }
  } else {
    console.log("H404_PG_TEST_DATABASE_URL unset; structural checks only:", files.map(f => f.version).join(", "));
  }

  if (!process.exitCode) console.log("sql migration check ok");
}

main().catch(error => {
  const code = /^[A-Z0-9_]{5,40}$/.test(error.code) ? error.code : "MIGRATION_CHECK_ERROR";
  fail(code);
});