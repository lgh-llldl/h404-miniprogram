"use strict";

// C04 outbound delivery queue for simulated WeCom / subscription / cloud print / phone.
// Runs strictly after B02-1 consumption and outside any A-side order transaction.
// Single-writer local JSON file with atomic rename, mirroring the B02-1 journal.
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { actor } = require("./routing");
const { check, id } = require("./facts");
const { adapterFor, createAdapters } = require("./adapters");

const TERMINAL = new Set(["sent", "dead", "cancelled", "skipped"]);

function validateRetryPolicy(p) {
  check(p && typeof p === "object", "RETRY_POLICY_REQUIRED");
  check(Number.isInteger(p.maxAttempts) && p.maxAttempts >= 1 && p.maxAttempts <= 20, "RETRY_POLICY_REQUIRED");
  check(Number.isInteger(p.baseDelayMs) && p.baseDelayMs > 0, "RETRY_POLICY_REQUIRED");
  check(typeof p.factor === "number" && p.factor >= 1 && p.factor <= 10, "RETRY_POLICY_REQUIRED");
  check(Number.isInteger(p.maxDelayMs) && p.maxDelayMs >= p.baseDelayMs, "RETRY_POLICY_REQUIRED");
  return { maxAttempts: p.maxAttempts, baseDelayMs: p.baseDelayMs, factor: p.factor, maxDelayMs: p.maxDelayMs };
}

// Exponential backoff: base * factor^(attempt-1), capped. attempt is the attempt that just failed.
function backoffMs(policy, attempt) {
  return Math.min(policy.maxDelayMs, Math.round(policy.baseDelayMs * policy.factor ** Math.max(0, attempt - 1)));
}

function openQueue({ file, directory, adapters = createAdapters(), retryPolicy, clock = () => Date.now(),
  inspectPlan = null }) {
  check(typeof file === "string" && file.startsWith("/"), "CONFIG_REQUIRED");
  check(directory?.sessions instanceof Map, "CONFIG_REQUIRED");
  const policy = validateRetryPolicy(retryPolicy);
  let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {
    format: "c04-1", jobs: [], audit: [], alerts: [], grantsUsed: [], timeoutRules: [], timeoutPlans: [],
    phoneLog: [], reprintRequests: []
  };
  check(state.format === "c04-1", "WRONG_QUEUE_FILE");
  function commit(next) {
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600, flush: true });
      fs.renameSync(tmp, file);
      state = next;
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
  const iso = ms => new Date(ms).toISOString();
  function audit(next, job, action, detail = {}) {
    next.audit.push({ at: iso(clock()), jobId: job?.jobId ?? null, eventId: job?.eventId ?? null,
      orderId: job?.orderId ?? null, adapter: job?.adapter ?? null, action, ...detail });
  }
  function alert(next, job, code) {
    const key = code + "|" + (job?.jobId ?? job?.planId ?? "-");
    if (next.alerts.some(a => a.key === key)) return; // deduplicated failure alert
    next.alerts.push({ key, code, jobId: job?.jobId ?? null, planId: job?.planId ?? null,
      orderId: job?.orderId ?? null, adapter: job?.adapter ?? null, at: iso(clock()), acknowledged: false });
  }
  function admin(handle, write = false) {
    const p = actor(directory, handle);
    check(p.role === "admin" && p.audit === true && (!write || p.readOnly !== true), "FORBIDDEN");
    return p;
  }

  // ---- enqueue -------------------------------------------------------------
  function put(next, spec) {
    const existing = next.jobs.find(j => j.idempotencyKey === spec.idempotencyKey);
    if (existing) {
      check(existing.adapter === spec.adapter && existing.recipientRef === spec.recipientRef &&
        existing.orderId === spec.orderId, "IDEMPOTENCY_CONFLICT");
      return { job: existing, created: false };
    }
    const job = { jobId: "job_" + randomUUID(), status: "queued", attempts: 0, queries: 0,
      nextAttemptAt: clock(), providerRequestId: null, lastReason: null, createdAt: iso(clock()),
      history: [], ...spec };
    next.jobs.push(job);
    audit(next, job, "enqueued", { idempotencyKey: job.idempotencyKey });
    return { job, created: true };
  }

  // Import B02-1 journal messages (already routed, deduplicated and privacy-filtered).
  function enqueueMessages(messages) {
    check(Array.isArray(messages), "BAD_MESSAGES");
    const next = structuredClone(state);
    const out = { created: 0, duplicate: 0, internal: 0, skipped: 0 };
    for (const m of messages) {
      const adapter = adapterFor(m.channel);
      if (!adapter) { out.internal++; continue; }
      if (m.status !== "sent") { out.skipped++; continue; } // B02-1 owns its own failed-only retry
      const grantId = adapter === "subscription" && typeof m.once === "string" ? m.once : null;
      const spec = { idempotencyKey: m.dedupeKey + "|" + adapter, adapter, channel: m.channel,
        recipientRef: m.recipientRef,
        eventId: m.eventId, sourceJobId: m.jobId, orderId: m.orderId ?? null,
        merchantId: m.merchantId ?? null, merchantOrderId: m.merchantOrderId ?? null,
        purpose: m.purpose, summary: m.summary, grantId };
      if (adapter === "subscription" && !grantId) {
        const { job } = put(next, { ...spec, status: "skipped", lastReason: "SUBSCRIPTION_NOT_AUTHORIZED" });
        audit(next, job, "skipped", { reason: "SUBSCRIPTION_NOT_AUTHORIZED" });
        out.skipped++;
        continue;
      }
      out[put(next, spec).created ? "created" : "duplicate"]++;
    }
    commit(next);
    return out;
  }

  // Import B04-1 print jobs that the simulated printer confirmed as printed-requested batches.
  function enqueuePrintJobs(printJobs) {
    const next = structuredClone(state);
    const out = { created: 0, duplicate: 0 };
    for (const p of printJobs) {
      if (p.channel !== "hot_food") continue;
      if (!["queued", "printed", "retryable", "unknown"].includes(p.status)) continue;
      const spec = { idempotencyKey: "print|" + p.jobId + "|cloud_print", adapter: "cloud_print",
        channel: "cloud_print", recipientRef: p.merchantId, eventId: p.eventId ?? null, orderId: p.orderId,
        merchantId: p.merchantId, merchantOrderId: p.merchantOrderId, purpose: p.copy ? "reprint" : "kitchen_ticket",
        summary: p.copy ? "补打，非新增订单" : "厨房原单", batchId: p.jobId, copy: p.copy === true };
      out[put(next, spec).created ? "created" : "duplicate"]++;
    }
    commit(next);
    return out;
  }

  // ---- worker --------------------------------------------------------------
  let busy = false;
  async function drain({ limit = 100 } = {}) {
    check(!busy, "DRAIN_IN_PROGRESS");
    busy = true;
    try {
      const result = { sent: 0, retried: 0, dead: 0, unknown: 0, skipped: 0, cancelled: 0 };
      const due = state.jobs.filter(j => !TERMINAL.has(j.status) && j.nextAttemptAt <= clock())
        .slice(0, limit).map(j => j.jobId);
      for (const jobId of due) {
        const job = state.jobs.find(j => j.jobId === jobId);
        if (!job || TERMINAL.has(job.status)) continue;
        if (job.status === "unknown") await resolveUnknown(job);
        else await attempt(job);
        const after = state.jobs.find(j => j.jobId === jobId);
        if (after.status === "sent") result.sent++;
        else if (after.status === "retry") result.retried++;
        else if (after.status === "dead") result.dead++;
        else if (after.status === "unknown") result.unknown++;
        else if (after.status === "skipped") result.skipped++;
        else if (after.status === "cancelled") result.cancelled++;
      }
      return result;
    } finally {
      busy = false;
    }
  }

  function transition(jobId, patch, action, detail) {
    const next = structuredClone(state);
    const job = next.jobs.find(j => j.jobId === jobId);
    const before = job.status;
    Object.assign(job, patch);
    job.history.push({ at: iso(clock()), action, before, status: job.status, reason: job.lastReason ?? null });
    audit(next, job, action, { before, status: job.status, attempt: job.attempts, ...detail });
    return { next, job };
  }

  function fail(jobId, reason, permanent, detail) {
    const job = state.jobs.find(j => j.jobId === jobId);
    const attempts = job.attempts;
    const exhausted = permanent || attempts >= policy.maxAttempts;
    const delay = backoffMs(policy, attempts);
    const { next, job: j } = transition(jobId, exhausted ?
      { status: "dead", lastReason: reason, deadAt: iso(clock()) } :
      { status: "retry", lastReason: reason, nextAttemptAt: clock() + delay },
      exhausted ? "dead_letter" : "retry_scheduled", { reason, ...(exhausted ? {} : { delayMs: delay }), ...detail });
    if (exhausted) alert(next, j, permanent ? "NOTIFY_PERMANENT_FAILURE" : "NOTIFY_DEAD_LETTER");
    commit(next);
  }

  async function attempt(job) {
    // Subscription grants are one-shot: never assume one authorization allows unlimited sends.
    if (job.adapter === "subscription" && state.grantsUsed.includes(job.grantId + "|" + job.recipientRef)) {
      const { next } = transition(job.jobId, { status: "skipped", lastReason: "SUBSCRIPTION_GRANT_CONSUMED" },
        "skipped", { reason: "SUBSCRIPTION_GRANT_CONSUMED" });
      commit(next);
      return;
    }
    if (job.planId) {
      // Timeout reminder/phone: re-check the plan right before sending (accept vs. call race).
      const plan = state.timeoutPlans.find(x => x.planId === job.planId);
      const current = plan && plan.status === "closed" ? plan.closedReason || "closed" :
        plan && inspectPlan ? await inspectPlan(structuredClone(plan)) : plan ? "unknown_state" : "pending";
      if (current == null) {
        const { next } = transition(job.jobId, { nextAttemptAt: clock() + policy.baseDelayMs },
          "deferred_state_unavailable", {});
        commit(next);
        return;
      }
      if (current !== "pending") {
        const { next } = transition(job.jobId, { status: "cancelled", lastReason: "NO_LONGER_PENDING" },
          "cancelled_before_call", { current });
        commit(next);
        return;
      }
    }
    // Persist "unknown" before calling the provider: a crash mid-send is resolved by query, not resend.
    let { next } = transition(job.jobId, { status: "unknown", attempts: job.attempts + 1 }, "send_started", {});
    commit(next);
    const receipt = await adapters.send(job);
    if (receipt.result === "accepted") {
      ({ next } = transition(job.jobId, { status: "sent", providerRequestId: receipt.providerRequestId,
        lastReason: null, sentAt: iso(clock()) }, receipt.deduplicated ? "provider_deduplicated" : "sent",
        { providerRequestId: receipt.providerRequestId, elapsedMs: receipt.elapsedMs }));
      const j = next.jobs.find(x => x.jobId === job.jobId);
      if (j.adapter === "subscription") next.grantsUsed.push(j.grantId + "|" + j.recipientRef);
      if (j.adapter === "phone") next.phoneLog.push({ jobId: j.jobId, contactRef: j.recipientRef, at: clock() });
      commit(next);
    } else if (receipt.result === "unknown") {
      ({ next } = transition(job.jobId, { status: "unknown", providerRequestId: receipt.providerRequestId,
        lastReason: receipt.reason, nextAttemptAt: clock() + backoffMs(policy, job.attempts + 1) },
        "receipt_unknown", { providerRequestId: receipt.providerRequestId }));
      commit(next);
    } else {
      ({ next } = transition(job.jobId, { providerRequestId: receipt.providerRequestId }, "send_failed",
        { providerRequestId: receipt.providerRequestId }));
      commit(next);
      fail(job.jobId, receipt.reason || receipt.result, receipt.result === "failed_permanent", {});
    }
  }

  async function resolveUnknown(job) {
    const receipt = await adapters.query(job);
    if (receipt.result === "delivered") {
      const { next } = transition(job.jobId, { status: "sent", lastReason: null, sentAt: iso(clock()) },
        "query_delivered", {});
      const j = next.jobs.find(x => x.jobId === job.jobId);
      if (j.adapter === "subscription") next.grantsUsed.push(j.grantId + "|" + j.recipientRef);
      if (j.adapter === "phone") next.phoneLog.push({ jobId: j.jobId, contactRef: j.recipientRef, at: clock() });
      commit(next);
      return;
    }
    if (receipt.result === "not_delivered") {
      const { next } = transition(job.jobId, { status: "retry", lastReason: "CONFIRMED_NOT_DELIVERED" },
        "query_not_delivered", {});
      commit(next);
      // confirmed not delivered: count toward the retry budget with backoff
      const j = state.jobs.find(x => x.jobId === job.jobId);
      if (j.attempts >= policy.maxAttempts) fail(job.jobId, "CONFIRMED_NOT_DELIVERED", false, {});
      else {
        const n2 = structuredClone(state);
        n2.jobs.find(x => x.jobId === job.jobId).nextAttemptAt = clock() + backoffMs(policy, j.attempts);
        commit(n2);
      }
      return;
    }
    const queries = job.queries + 1;
    if (queries + job.attempts >= policy.maxAttempts + policy.maxAttempts) {
      const { next, job: j } = transition(job.jobId, { status: "dead", queries, lastReason: "RECEIPT_UNRESOLVED",
        deadAt: iso(clock()) }, "dead_letter", { reason: "RECEIPT_UNRESOLVED" });
      alert(next, j, "NOTIFY_RECEIPT_UNRESOLVED");
      commit(next);
      return;
    }
    const { next } = transition(job.jobId, { queries, nextAttemptAt: clock() + backoffMs(policy, queries + job.attempts) },
      "query_still_unknown", {});
    commit(next);
  }

  // Crash recovery: jobs left "unknown" (persisted before send) are queried, never blindly resent.
  function recover() {
    return state.jobs.filter(j => j.status === "unknown").length;
  }

  // ---- dead letter administration -----------------------------------------
  function deadLetters(handle) {
    admin(handle);
    return structuredClone(state.jobs.filter(j => j.status === "dead").map(({ content, ...j }) => j));
  }
  function redrive(handle, jobId, { reason, requestId, confirm } = {}) {
    const p = admin(handle, true);
    check(confirm === true && typeof reason === "string" && reason.trim() && reason.length <= 100, "INVALID_REDRIVE");
    const key = id(requestId);
    const prior = state.audit.find(a => a.action === "redrive" && a.requestId === key);
    if (prior) { check(prior.jobId === jobId, "REQUEST_CONFLICT"); return prior.jobId; }
    const job = state.jobs.find(j => j.jobId === jobId);
    check(job && job.status === "dead", "NOT_DEAD_LETTER");
    const { next } = transition(jobId, { status: "queued", attempts: 0, queries: 0, nextAttemptAt: clock(),
      lastReason: null }, "redrive", { operator: id(p.id), reason: reason.trim(), requestId: key });
    commit(next);
    return jobId;
  }
  function alerts(handle) {
    admin(handle);
    return structuredClone(state.alerts);
  }
  function trace(handle, orderId) {
    admin(handle);
    const jobs = state.jobs.filter(j => !orderId || j.orderId === orderId).map(({ content, recheckState, ...j }) => j);
    const ids = new Set(jobs.map(j => j.jobId));
    return structuredClone({ jobs, audit: state.audit.filter(a => !orderId || a.orderId === orderId || ids.has(a.jobId)),
      alerts: state.alerts.filter(a => !orderId || a.orderId === orderId),
      timeoutPlans: state.timeoutPlans.filter(p => !orderId || p.orderId === orderId) });
  }

  return { state: () => structuredClone(state), commit, put, enqueueMessages, enqueuePrintJobs, drain, recover,
    deadLetters, redrive, alerts, trace, policy, clock, iso, audit, alert, admin, transition };
}

module.exports = { openQueue, backoffMs, validateRetryPolicy };
