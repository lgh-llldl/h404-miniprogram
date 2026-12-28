"use strict";

const fs = require("node:fs");
const { randomUUID, createHash } = require("node:crypto");
const { normalize, snapshot, check, id } = require("./facts");
const { routes, actor, eligible, canView } = require("./routing");

const now = () => new Date().toISOString();
const hash = value => createHash("sha256").update(value).digest("hex");

// One writer per local simulation. A single atomic rename commits projection, messages,
// idempotency evidence and GET cursor. Nothing in this file is an A-side business write.
function openJournal({ file, consumer, directory, mockPrint, simulateFailure = () => false }) {
  check(file && consumer && directory?.sessions instanceof Map && directory.customers instanceof Map &&
    directory.grants instanceof Map, "CONFIG_REQUIRED");
  let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {
    format: 1, consumer, cursor: null, orders: [], events: [], messages: [], attempts: [], issues: []
  };
  check(state.format === 1 && state.consumer === consumer, "WRONG_CONSUMER");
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

  function attempt(next, event, route, existing) {
    const { once, ...fields } = route;
    const dedupeKey = [event.eventId, route.channel, route.recipientRef, route.purpose,
      route.merchantOrderId ?? "-", "v1"].join("|");
    if (!existing && next.messages.some(m => m.dedupeKey === dedupeKey ||
      (once && m.once === hash(once) && m.recipientRef === route.recipientRef))) return;
    const msg = existing || {
      jobId: randomUUID(), eventId: event.eventId, eventType: event.eventType,
      requestId: event.requestId, orderId: event.orderId, membershipPurchaseId: event.membershipPurchaseId,
      ...fields, dedupeKey, once: once && hash(once)
    };
    const start = performance.now();
    const failed = simulateFailure(Object.freeze({ ...msg })) === true;
    msg.status = failed ? "failed_retryable" : "sent";
    msg.processedAt = now();
    msg.failureReason = failed ? "MOCK_SEND_FAILED" : null;
    if (!existing) next.messages.push(msg);
    next.attempts.push({ jobId: msg.jobId, providerRequestId: "mock_" + randomUUID(),
      status: msg.status, at: msg.processedAt, reason: msg.failureReason,
      elapsedMs: Math.round(performance.now() - start) });
  }

  async function ingest(raw, readOrder, poll = false) {
    const { event: e, key } = normalize(raw, state.orders, state.events);
    const businessKey = hash(key);
    const next = structuredClone(state);
    const sameId = next.events.find(x => x.eventId === e.eventId);
    check(!sameId || (sameId.businessKey === businessKey && sameId.orderId === e.orderId &&
      (!e.merchantOrderId || sameId.merchantOrderId === e.merchantOrderId) &&
      (!e.merchantId || sameId.merchantId === e.merchantId) &&
      sameId.runnerId === e.runnerId && sameId.taskId === e.taskId), "EVENT_ID_CONFLICT");
    const prior = sameId || next.events.find(x => x.businessKey === businessKey);
    const row = prior || { ...e, businessKey, result: "processed", processedAt: now(), replays: 0 };
    if (prior) row.replays++;
    else next.events.push(row);
    const pending = next.messages.filter(m => m.eventId === row.eventId && m.status === "failed_retryable");
    const newer = next.events.some(x => x.result !== "stale" && x.aggregateId === e.aggregateId &&
      x.aggregateType === e.aggregateType && x.version > e.version);
    // Payments and activations remain historical facts after a later refund/entitlement.
    const historical = ["payment.succeeded", "membership.activated", "payment.exception", "refund.exception"].includes(e.eventType);
    if ((!prior || pending.length) && newer && !historical) {
      if (!prior) row.result = "stale";
      for (const m of pending) Object.assign(m, { status: "cancelled", failureReason: "SUPERSEDED", processedAt: now() });
    } else if (!prior || pending.length) {
      const index = next.orders.findIndex(o => o.orderId === e.orderId);
      const previous = next.orders[index];
      const view = e.orderId ? await readOrder(e.orderId) : null;
      const order = e.orderId ? snapshot(view, e, previous) : null;
      const plans = routes(e, order, view, directory);
      if (!prior) {
        row.merchantId = e.merchantId;
        row.merchantOrderId = e.merchantOrderId;
        if (order) next.orders[index === -1 ? next.orders.length : index] = order;
        if (mockPrint && order?.channel === "hot_food") require("./printer").enqueue(next, row);
        for (const plan of plans) attempt(next, row, plan);
      } else {
        // Replays never broaden recipients. Recheck bindings before a failed-only retry.
        for (const msg of pending) {
          const plan = plans.find(p => p.recipientRef === msg.recipientRef && p.channel === msg.channel &&
            p.purpose === msg.purpose && p.merchantOrderId === msg.merchantOrderId);
          if (plan) attempt(next, row, plan, msg);
          else Object.assign(msg, { status: "cancelled", processedAt: now(), failureReason: "NO_LONGER_ELIGIBLE" });
        }
      }
    }
    const failed = next.messages.some(m => m.eventId === row.eventId && m.status === "failed_retryable");
    if (failed) {
      for (const p of directory.sessions.values()) {
        if (p.active === true && ["admin", "owner"].includes(p.role)) {
          attempt(next, row, { recipientRef: p.role + ":" + id(p.id), channel: "mock_staff",
            purpose: "send_failure", summary: "模拟通知失败，请核对消息记录", taskId: e.taskId,
            merchantId: e.merchantId, merchantOrderId: e.merchantOrderId });
        }
      }
    }
    if (poll && !failed) next.cursor = e.eventId;
    commit(next);
    return failed ? "failed" : prior ? "duplicate" : row.result;
  }

  function issue(eventId, code) {
    const next = structuredClone(state);
    next.issues.push({ eventId: /^[a-zA-Z0-9_-]{8,128}$/.test(eventId) ? eventId : null, code, at: now() });
    commit(next);
  }
  function trace(handle, orderId) {
    const person = actor(directory, handle);
    check(person.role === "admin" && person.audit === true, "FORBIDDEN");
    const select = x => !orderId || x.orderId === orderId;
    const messages = state.messages.filter(select);
    const jobs = new Set(messages.map(m => m.jobId));
    const events = state.events.filter(select);
    return structuredClone({ events, messages, orders: state.orders.filter(select),
      attempts: state.attempts.filter(a => jobs.has(a.jobId)),
      issues: state.issues.filter(i => !orderId || events.some(e => e.eventId === i.eventId)) });
  }
  function inbox(handle) {
    const person = actor(directory, handle);
    return state.messages.filter(m => m.status === "sent" && canView(person, m,
      state.orders.find(o => o.orderId === m.orderId), directory))
      .map(({ orderId, merchantOrderId, merchantId, taskId, purpose, channel, summary, processedAt }) =>
        ({ orderId, merchantOrderId, merchantId, taskId, purpose, channel, summary, processedAt }));
  }
  function available(handle) {
    const person = actor(directory, handle);
    check(person.role === "runner", "FORBIDDEN");
    return state.orders.filter(o => o.offered && eligible(person, o, true))
      .map(({ taskId, channel, campusId, stores }) => ({ taskId, channel, campusId, merchantCount: stores.length }));
  }

  function processed(eventId) {
    return state.events.some(e => e.eventId === eventId) &&
      !state.messages.some(m => m.eventId === eventId && m.status === "failed_retryable");
  }
  function printJobs() { return structuredClone(state.printJobs || []); }
  function savePrint(job) {
    const next = structuredClone(state);
    const jobs = next.printJobs;
    const index = jobs.findIndex(x => x.jobId === job.jobId);
    jobs[index < 0 ? jobs.length : index] = structuredClone(job);
    commit(next);
  }
  return { printJobs, savePrint, ingest, issue, trace, inbox, available, processed, cursor: () => state.cursor };
}

module.exports = { openJournal };
