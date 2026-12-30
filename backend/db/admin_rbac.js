"use strict";
const { fail } = require("../mock/lib/quote");

// Technical deny-by-default separation-of-duties mechanism behind a disabled flag.
// Official role split and independent human assignment MUST be confirmed by the product owner.
// Default (H404_ADMIN_RBAC_SEPARATION !== "1"): disabled, preserving existing behavior without granting new powers.

const OPERATIONS_WRITE_ACTIONS = new Set([
  "management:pricing",
  "management:products",
  "management:merchants",
  "management:staff",
  "management:runners",
  "management:exceptions",
  "management:after_sales",
]);

const FUNDS_APPROVAL_ACTIONS = new Set([
  "refund:approve",
  "refund:reject",
  "finance:review",
  "finance:adjust",
  "finance:resolve",
  "finance:hold",
  "finance:generate",
  "finance:price",
  "finance:rates",
]);

const READ_ACTIONS = new Set([
  "management:read",
  "finance:read",
]);

function isSeparationEnabled(env = process.env) {
  return env.H404_ADMIN_RBAC_SEPARATION === "1";
}

function parseScopeMap(env = process.env) {
  const raw = env.H404_ADMIN_SCOPE_MAP;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function requiredScopeFor(actionKey) {
  if (OPERATIONS_WRITE_ACTIONS.has(actionKey)) return "ops_admin";
  if (FUNDS_APPROVAL_ACTIONS.has(actionKey)) return "finance_approver";
  if (READ_ACTIONS.has(actionKey)) return "admin_read";
  return "unmapped_denied";
}

function hasScope(scopes, required) {
  if (!Array.isArray(scopes) || required === "unmapped_denied") return false;
  if (required === "admin_read") {
    return scopes.includes("admin_read") || scopes.includes("ops_admin") || scopes.includes("finance_approver");
  }
  return scopes.includes(required);
}

function enforceAdminSeparation({ auth, actionKey, businessId = null, requestId = null, env = process.env }) {
  if (!isSeparationEnabled(env)) return;
  if (!auth || auth.role !== "admin") {
    fail("FORBIDDEN", "无管理员权限", 403);
  }
  const required = requiredScopeFor(actionKey);
  const scopeMap = parseScopeMap(env);
  const granted = scopeMap[auth.userId];
  if (hasScope(granted, required)) return;

  const err = new Error("当前管理员角色无权执行该操作");
  err.code = "ADMIN_SCOPE_DENIED";
  err.status = 403;
  err.rbacAudit = {
    actorId: auth.actorId || auth.userId,
    businessId: businessId || actionKey,
    summary: `Denied ${actionKey}: requires ${required}`,
    beforeDiff: { grantedScopes: Array.isArray(granted) ? granted : [] },
    afterDiff: { actionKey, requiredScope: required, decision: "deny" },
    requestId,
  };
  throw err;
}

// Persist denial audit OUTSIDE any rolled-back write transaction.
async function recordDeniedAudit(db, err) {
  if (!db || !err?.rbacAudit) return;
  const a = err.rbacAudit;
  try {
    await db.query(
      `INSERT INTO audit_logs(id, actor_id, action, business_id, summary, before_diff, after_diff, request_id)
       VALUES(gen_random_uuid(), $1, 'admin.rbac_denied', $2, $3, $4::jsonb, $5::jsonb, $6)`,
      [a.actorId, a.businessId, a.summary, JSON.stringify(a.beforeDiff), JSON.stringify(a.afterDiff), a.requestId]
    );
  } catch {
    // Never suppress the 403 denial if audit write fails.
  }
}

module.exports = {
  isSeparationEnabled,
  requiredScopeFor,
  hasScope,
  enforceAdminSeparation,
  recordDeniedAudit,
  OPERATIONS_WRITE_ACTIONS,
  FUNDS_APPROVAL_ACTIONS,
};
