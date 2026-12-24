#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "../../..");
const SQL_PATH = path.join(ROOT, "backend/db/migrations/0001_init.sql");

const COMBINED_PATH = path.join(path.dirname(SQL_PATH), "0002_combined_membership.sql");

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

function fail(message) {
  console.error("SQL CHECK FAIL:", message);
  process.exitCode = 1;
}

function main() {
  const sql = fs.readFileSync(SQL_PATH, "utf8");
  const combined = fs.readFileSync(COMBINED_PATH, "utf8");
  for (const needle of ["quotes_pass_leg", "membership_one_pending_purchase", "payments_has_target",
    "payments_one_order_charge", "payments_one_pass_charge", "check_mock_payment_legs", "refunds_by_payment", "check_noodle_posting", "noodle_balance"]) {
    if (!combined.includes(needle)) fail("missing combined payment protection " + needle);
  }
  const sqlNoComments = sql.replace(/--.*$/gm, "");
  if (/CREATE TABLE\s+snapshot\b/i.test(sqlNoComments)) fail("forbidden snapshot table");
  if (/\b(REAL|DOUBLE PRECISION|FLOAT4|FLOAT8|MONEY)\b/.test(sqlNoComments) || /\bFLOAT\b/.test(sqlNoComments)) fail("floating or money type found");
  if (/price\s+(NUMERIC|DECIMAL)/i.test(sqlNoComments)) fail("decimal money column found");

  for (const table of REQUIRED_TABLES) {
    const re = new RegExp("CREATE TABLE\\s+" + table + "\\b", "i");
    if (!re.test(sql)) fail("missing table " + table);
  }
  for (const snippet of REQUIRED_SNIPPETS) {
    if (!sql.includes(snippet)) fail("missing required snippet: " + snippet);
  }

  const fenColumns = sql.match(/\b\w+_fen\b/g) || [];
  if (fenColumns.length < 20) fail("too few *_fen columns");

  const psql = spawnSync("psql", ["--version"], { encoding: "utf8" });
  if (psql.status === 0) {
    const db = "h404_mig_check_" + Date.now();
    const env = Object.assign({}, process.env);
    const drop = spawnSync("psql", ["-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", "DROP DATABASE IF EXISTS " + db], { encoding: "utf8", env });
    const created = spawnSync("psql", ["-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", "CREATE DATABASE " + db], { encoding: "utf8", env });
    if (created.status !== 0) {
      const sudoCreate = spawnSync("sudo", ["-u", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-c", "DROP DATABASE IF EXISTS " + db], { encoding: "utf8" });
      const sudoDb = spawnSync("sudo", ["-u", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-c", "CREATE DATABASE " + db], { encoding: "utf8" });
      if (sudoDb.status !== 0) {
        console.log(sudoCreate.stderr || created.stderr);
        fail("could not create check database");
        return;
      }
      const applied = spawnSync("sudo", ["-u", "postgres", "psql", "-d", db, "-v", "ON_ERROR_STOP=1", "-f", SQL_PATH, "-f", COMBINED_PATH], { encoding: "utf8" });
      if (applied.status !== 0) {
        console.error(applied.stderr);
        fail("psql rejected migrations");
      } else {
        const gates = spawnSync("sudo", ["-u", "postgres", "psql", "-d", db, "-tAc", "SELECT COUNT(*) FROM feature_gates WHERE enabled AND gate_key LIKE 'live_%' OR gate_key IN ('auto_voice_call','production_publish') AND enabled"], { encoding: "utf8" });
        if (String(gates.stdout).trim() !== "0") fail("live feature gate is open");
        console.log("psql applied 0001 and 0002");
      }
      spawnSync("sudo", ["-u", "postgres", "psql", "-c", "DROP DATABASE IF EXISTS " + db], { encoding: "utf8" });
    } else {
      if (drop.status !== 0) {
        /* ignore */
      }
      const applied = spawnSync("psql", ["-d", db, "-v", "ON_ERROR_STOP=1", "-f", SQL_PATH, "-f", COMBINED_PATH], { encoding: "utf8", env });
      if (applied.status !== 0) {
        console.error(applied.stderr);
        fail("psql rejected migrations");
      } else {
        console.log("psql applied 0001 and 0002");
      }
      spawnSync("psql", ["-d", "postgres", "-c", "DROP DATABASE IF EXISTS " + db], { encoding: "utf8", env });
    }
  } else {
    console.log("psql not available; structural checks only");
  }

  if (!process.exitCode) console.log("sql migration check ok");
}

main();
