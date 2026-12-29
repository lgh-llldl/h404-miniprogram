"use strict";

// C04 timeout reminder / phone escalation planner (simulated).
// Durations are NEVER defaulted: every node comes from an admin rule scoped by
// store (merchantId), business (channel) and Beijing-time slot. Unconfigured => no schedule.
const { actor } = require("./routing");
const { check, id } = require("./facts");

const NODES = ["firstReminderSeconds", "repeatReminderSeconds", "phoneSeconds", "adminEscalationSeconds"];
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const CHANNELS = new Set(["hot_food", "convenience"]);
const SUBJECTS = new Set(["merchant", "runner"]);

function beijingMinute(ms) {
  const d = new Date(ms + 8 * 3600000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
const toMinute = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
function inSlot(minute, start, end) {
  const a = toMinute(start), b = toMinute(end);
  if (a === b) return true; // full day
  return a < b ? minute >= a && minute < b : minute >= a || minute < b; // overnight slot
}

function validateRule(r) {
  check(r && typeof r === "object", "BAD_TIMEOUT_RULE");
  check(SUBJECTS.has(r.subject), "BAD_TIMEOUT_RULE");
  check(CHANNELS.has(r.channel), "BAD_TIMEOUT_RULE");
  // Merchant reminders are configured per store; runner reminders per business (store optional).
  if (r.subject === "merchant") id(r.merchantId);
  else check(r.merchantId == null || typeof r.merchantId === "string", "BAD_TIMEOUT_RULE");
  check(typeof r.slotStart === "string" && HHMM.test(r.slotStart) &&
    typeof r.slotEnd === "string" && HHMM.test(r.slotEnd), "BAD_TIMEOUT_SLOT");
  let previous = 0;
  let seen = 0;
  for (const node of NODES) {
    const v = r[node];
    if (v == null) continue;
    check(Number.isInteger(v) && v > 0 && v <= 7 * 86400, "BAD_TIMEOUT_RULE");
    check(v > previous, "TIMEOUT_ORDER_INVALID"); // strictly increasing node order
    previous = v;
    seen++;
  }
  check(seen > 0, "BAD_TIMEOUT_RULE");
  if (r.phoneSeconds != null) {
    // Phone needs explicit rate limit and cooldown; no defaults.
    check(Number.isInteger(r.phoneCooldownSeconds) && r.phoneCooldownSeconds > 0, "PHONE_LIMITS_REQUIRED");
    check(Number.isInteger(r.phoneMaxCallsPerHour) && r.phoneMaxCallsPerHour > 0, "PHONE_LIMITS_REQUIRED");
  }
  return true;
}

function createReminders(queue, { directory, contacts = () => [] }) {
  const { state, commit, put, audit, alert, clock, iso } = queue;

  function configure(handle, rules) {
    const p = actor(directory, handle);
    check(p.role === "admin" && p.audit === true, "FORBIDDEN");
    check(Array.isArray(rules), "BAD_TIMEOUT_RULE");
    for (const r of rules) validateRule(r);
    const next = structuredClone(state());
    const revision = (next.timeoutRevision ?? 0) + 1;
    next.timeoutRevision = revision;
    next.timeoutRules = rules.map(r => ({ subject: r.subject, channel: r.channel, merchantId: r.merchantId ?? null,
      slotStart: r.slotStart, slotEnd: r.slotEnd,
      ...Object.fromEntries(NODES.map(n => [n, r[n] ?? null])),
      phoneCooldownSeconds: r.phoneCooldownSeconds ?? null, phoneMaxCallsPerHour: r.phoneMaxCallsPerHour ?? null,
      revision }));
    next.audit.push({ at: iso(clock()), action: "timeout_rules_configured", operator: id(p.id), revision,
      ruleCount: rules.length });
    commit(next);
    return revision;
  }

  function findRule(rules, { subject, channel, merchantId, releasedAt }) {
    const minute = beijingMinute(releasedAt);
    const candidates = rules.filter(r => r.subject === subject && r.channel === channel &&
      inSlot(minute, r.slotStart, r.slotEnd));
    if (subject === "merchant") return candidates.find(r => r.merchantId === merchantId) ?? null;
    return candidates.find(r => r.merchantId != null && r.merchantId === merchantId) ??
      candidates.find(r => r.merchantId == null) ?? null;
  }

  // releasedAt: merchant task release (manual / auto-accept failure) or runner task opened, epoch ms.
  function plan({ subject, channel, merchantId = null, orderId, merchantOrderId = null, taskId = null, releasedAt }) {
    check(SUBJECTS.has(subject) && CHANNELS.has(channel) && Number.isFinite(releasedAt), "BAD_TIMEOUT_PLAN");
    const key = [subject, orderId, merchantOrderId ?? taskId ?? "-"].join("|");
    const s = state();
    const prior = s.timeoutPlans.find(p => p.key === key);
    if (prior) return structuredClone(prior); // idempotent planning
    const rule = findRule(s.timeoutRules, { subject, channel, merchantId, releasedAt });
    const next = structuredClone(s);
    const planId = "plan_" + key.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!rule) {
      const p = { planId, key, subject, channel, merchantId, orderId, merchantOrderId, taskId, releasedAt,
        status: "unconfigured", nodes: [] };
      next.timeoutPlans.push(p);
      audit(next, { planId, orderId }, "timeout_unconfigured", { subject, channel, merchantId });
      commit(next);
      return structuredClone(p);
    }
    const nodes = NODES.filter(n => rule[n] != null).map(n => ({ node: n, dueAt: releasedAt + rule[n] * 1000,
      status: "scheduled" }));
    const p = { planId, key, subject, channel, merchantId, orderId, merchantOrderId, taskId, releasedAt,
      status: "active", ruleRevision: rule.revision, rule: structuredClone(rule), nodes };
    next.timeoutPlans.push(p);
    audit(next, { planId, orderId }, "timeout_planned", { subject, channel, merchantId, revision: rule.revision,
      nodes: nodes.map(n => n.node) });
    commit(next);
    return structuredClone(p);
  }

  // inspect(plan) -> "pending" | "accepted" | "claimed" | "cancelled" | "invalid"
  // Worker re-reads current business state before executing any node (accept vs. call race).
  async function tick(inspect) {
    const out = { fired: 0, cancelled: 0, deferred: 0, phoneSkipped: 0 };
    const due = state().timeoutPlans.filter(p => p.status === "active" &&
      p.nodes.some(n => n.status === "scheduled" && n.dueAt <= clock())).map(p => p.planId);
    for (const planId of due) {
      const plan = state().timeoutPlans.find(p => p.planId === planId);
      const current = await inspect(structuredClone(plan));
      let next = structuredClone(state());
      let p = next.timeoutPlans.find(x => x.planId === planId);
      if (current !== "pending") {
        for (const n of p.nodes) if (n.status === "scheduled") n.status = "cancelled";
        p.status = "closed";
        p.closedReason = current;
        audit(next, { planId, orderId: p.orderId }, "timeout_cancelled", { current });
        commit(next);
        out.cancelled++;
        continue;
      }
      for (const node of p.nodes) {
        if (node.status !== "scheduled" || node.dueAt > clock()) continue;
        if (node.node === "phoneSeconds") {
          const rule = p.rule;
          const list = (await contacts(structuredClone(p))) || [];
          // Only pre-confirmed, consenting, currently on-duty contacts. Never rotate across runners.
          const contact = list.find(c => c.consented === true && c.onDuty === true &&
            (p.subject === "merchant" ? c.merchantId === p.merchantId : c.role === "runner"));
          if (!contact) {
            node.status = "skipped";
            node.reason = "NO_CONSENTED_DUTY_CONTACT";
            alert(next, { planId, orderId: p.orderId }, "PHONE_NO_DUTY_CONTACT");
            audit(next, { planId, orderId: p.orderId }, "phone_skipped", { reason: node.reason });
            out.phoneSkipped++;
            continue;
          }
          const calls = next.phoneLog.filter(c => c.contactRef === contact.contactRef);
          const last = calls.length ? Math.max(...calls.map(c => c.at)) : null;
          const hourCalls = calls.filter(c => clock() - c.at < 3600000).length;
          const cooling = last != null && clock() - last < rule.phoneCooldownSeconds * 1000;
          if (cooling || hourCalls >= rule.phoneMaxCallsPerHour) {
            node.status = "skipped";
            node.reason = cooling ? "PHONE_COOLDOWN" : "PHONE_RATE_LIMIT";
            audit(next, { planId, orderId: p.orderId }, "phone_skipped", { reason: node.reason });
            alert(next, { planId, orderId: p.orderId }, "PHONE_LIMIT_MANUAL_FOLLOWUP");
            out.phoneSkipped++;
            continue;
          }
          const { job } = put(next, { idempotencyKey: planId + "|phone", adapter: "phone", channel: "phone",
            recipientRef: id(contact.contactRef), orderId: p.orderId, merchantId: p.merchantId,
            merchantOrderId: p.merchantOrderId, purpose: p.subject + "_timeout_phone",
            summary: "超时电话提醒（模拟）", eventId: null, planId });
          node.status = "fired";
          node.jobId = job.jobId;
          audit(next, job, "phone_scheduled", { planId });
        } else {
          const admin = node.node === "adminEscalationSeconds";
          const recipient = admin ? "admin_duty" : p.subject === "merchant" ? p.merchantId : "runner_duty";
          const { job } = put(next, { idempotencyKey: planId + "|" + node.node, adapter: "wecom", channel: "mock_staff",
            recipientRef: id(recipient), orderId: p.orderId, merchantId: p.merchantId,
            merchantOrderId: p.merchantOrderId, eventId: null, planId,
            purpose: admin ? "timeout_admin_escalation" : p.subject + "_" + node.node,
            summary: admin ? "订单超时，请管理员协调" : "订单待处理，请打开工作台确认" });
          node.status = "fired";
          node.jobId = job.jobId;
        }
        out.fired++;
      }
      if (p.nodes.every(n => n.status !== "scheduled")) p.status = "done";
      commit(next);
    }
    return out;
  }

  // Explicit resolution (accepted / claimed / cancelled) cancels not-yet-executed nodes.
  function resolve(planKey, reason) {
    const next = structuredClone(state());
    const p = next.timeoutPlans.find(x => x.key === planKey);
    if (!p || p.status === "closed") return false;
    for (const n of p.nodes) if (n.status === "scheduled") n.status = "cancelled";
    p.status = "closed";
    p.closedReason = reason;
    // queued phone/reminder jobs for this plan that have not been sent are cancelled too
    for (const j of next.jobs) if (j.planId === p.planId && ["queued", "retry"].includes(j.status)) {
      j.status = "cancelled";
      j.lastReason = "NO_LONGER_PENDING";
    }
    audit(next, { planId: p.planId, orderId: p.orderId }, "timeout_resolved", { reason });
    commit(next);
    return true;
  }

  return { configure, plan, tick, resolve };
}

module.exports = { createReminders, validateRule, beijingMinute, inSlot };
