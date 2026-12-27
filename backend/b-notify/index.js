"use strict";

// Server module only. No HTTP handler, customer bundle, provider SDK, SQL or business writes.
const { openJournal } = require("./journal");
const { check, id } = require("./facts");

const outbox = "/events/outbox";
function createConsumer({ origin, mode, actorId, token, file, directory, simulateFailure, simulatePrint, pageSize = 20 }) {
  check(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).port !== "7897", "LOOPBACK_ONLY");
  check(mode === "mock" || mode === "lease", "UNSUPPORTED_MODE");
  check(Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= 50, "INVALID_PAGE_SIZE");
  check(typeof token === "string" && token.length && !/\s/.test(token), "INVALID_CREDENTIAL");
  if (mode === "mock") {
    // Memory Mock lacks /auth/me and has one fixed isolated admin session.
    check(actorId === "adm_demo" && token === "mock-admin-adm_demo", "FORBIDDEN");
  }
  const consumer = [origin, mode, "admin", id(actorId)].join("|");
  const mockPrint = mode === "mock" || typeof simulatePrint === "function";
  const journal = openJournal({ file, consumer, directory, mockPrint, simulateFailure });
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const base = origin + "/api/v1";
  async function api(path, body) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET", headers, redirect: "error",
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000)
    });
    const json = await response.json();
    if (!response.ok || json.code !== "OK" || !json.data || !json.requestId) {
      throw Object.assign(new Error("H404_HTTP_" + response.status), { status: response.status });
    }
    return json.data;
  }
  async function authorize() {
    const caps = await api("/meta/capabilities");
    check(caps.notifyMock === true && caps.printerMock === true &&
      ["liveMerchantFulfillment", "liveMembershipBilling", "livePayment", "liveSettlement", "autoVoiceCall",
        "productionPublish"].every(k => caps[k] === false), "SIMULATION_REQUIRED");
    if (mode === "lease") {
      const me = await api("/auth/me");
      check(me.active === true && me.role === "admin" && me.actorId === actorId &&
        me.permissionScope === "all", "FORBIDDEN");
    }
  }

  async function readOrder(orderId) {
    const order = await api("/orders/" + encodeURIComponent(id(orderId)));
    if (mode === "lease" && order.deliveryTaskId && ["assigned", "picked_up", "delivering"].includes(order.deliveryStatus)) {
      // A09 can deliver the claim before the open event. Recover campus from the
      // protected task summary without retaining the included address.
      const task = await api("/deliveries/" + id(order.deliveryTaskId));
      check(task.taskId === order.deliveryTaskId && task.orderId === orderId && task.channel === order.channel,
        "TASK_MISMATCH");
      order.taskCampusId = id(task.campusId);
    }
    return order;
  }
  async function pollEvent(raw) {
    try {
      return await journal.ingest(raw, readOrder, true);
    } catch (err) {
      // Legacy Mock can omit orderId from ready/rejected. Only an orphan needs
      // an admin lookup. Never guess from the last event or keep the full result.
      if (err.message !== "MISSING_ORDER_LINK" || raw.aggregateType !== "merchant_order") throw err;
      const { items } = await api("/admin/orders");
      const matches = items.filter(order => order.merchantOrders.some(s =>
        s.merchantOrderId === raw.aggregateId && (!raw.merchantId || s.merchantId === raw.merchantId)));
      check(matches.length === 1, "UNRESOLVED_SUB_ORDER");
      return journal.ingest({ ...raw, parentOrderId: matches[0].orderId }, readOrder, true);
    }
  }
  const printer = mockPrint && require("./printer").createPrinter({
    directory, journal, readOrder, simulate: simulatePrint
  });
  let busy = false;
  async function sync() {
    check(!busy, "SYNC_IN_PROGRESS");
    busy = true;
    try {
      await authorize();
      const result = mode === "lease" ? await claimBatch({api,pageSize,journal,readOrder}) : await pull();
      if (printer) await printer.drain();
      return result;
    } finally {
      busy = false;
    }
  }
  async function pull() {
    let count = 0;
    const visited = new Set();
    for (;;) {
      const cursor = journal.cursor();
      check(!visited.has(cursor), "CURSOR_LOOP");
      visited.add(cursor);
      const query = "?pageSize=" + pageSize + (cursor ? "&afterEventId=" + encodeURIComponent(cursor) : "");
      const { items } = await api(outbox + query);
      check(Array.isArray(items) && items.length <= pageSize, "BAD_PAGE");
      for (const raw of items) {
        let result;
        try {
          result = await pollEvent(raw);
        } catch (err) {
          journal.issue(raw?.eventId, "READ_OR_DISPATCH_FAILED");
          throw err;
        }
        if (result === "failed") return { count, failed: 1 };
        count++;
      }
      if (items.length < pageSize) return { count, failed: 0 };
    }
  }

  // SSE is a wake-up only. Memory Mock replays history even with Last-Event-ID.
  // Catch up via GET on ready and on each new frame, never advance from an SSE id.
  async function watch(signal, onSync = () => {}) {
    check(mode === "mock" && signal instanceof AbortSignal, "MOCK_STREAM_ONLY");
    await authorize();
    const cursor = journal.cursor();
    const res = await fetch(base + "/events/stream", {
      headers: { ...headers, ...(cursor ? { "Last-Event-ID": cursor } : {}) }, signal, redirect: "error"
    });
    check(res.ok && res.headers.get("content-type")?.startsWith("text/event-stream"), "STREAM_DENIED");
    let pending = "";
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        pending = (pending + decoder.decode(chunk, { stream: true })).replaceAll("\r\n", "\n");
        check(pending.length <= 1048576, "FRAME_LIMIT");
        let i;
        while ((i = pending.indexOf("\n\n")) !== -1) {
          const frame = pending.slice(0, i);
          pending = pending.slice(i + 2);
          if (signal.aborted) return;
          const frameId = /^id: *(\S+)/m.exec(frame)?.[1];
          if (!/^event: *ready$/m.test(frame) && (!frameId || journal.processed(frameId))) continue;
          const result = await sync();
          await onSync(result);
          if (result.failed || signal.aborted) return;
        }
      }
      if (!signal.aborted) throw new Error("STREAM_CLOSED");
    } catch (err) {
      if (!signal.aborted || err.name !== "AbortError") throw err;
    }
  }

  async function reprint(...args) {
    check(!busy, "SYNC_IN_PROGRESS");
    busy = true;
    try {
      await authorize();
      return await printer.reprint(...args);
    } finally {
      busy = false;
    }
  }
  const printing = printer ? { printStatus: printer.list, reprint,
    async preview(...args) { await authorize(); return printer.preview(...args); } } : {};
  return Object.freeze({ ...printing, sync, watch, trace: journal.trace, inbox: journal.inbox, available: journal.available });
}

  // A09 owns the lease, backoff and dead-letter policy. One batch per explicit call.
  // An uncertain ack is never followed by a blind nack or a second simulated send.
  async function claimBatch({api,pageSize,journal,readOrder}) {
    const { items } = await api(outbox + "/claim", { pageSize });
    check(Array.isArray(items) && items.length <= pageSize, "BAD_BATCH");
    const result = { acked: 0, retry: 0, dead: 0, conflict: 0 };
    for (const item of items) {
      const { event, leaseToken } = item;
      check(typeof leaseToken === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(leaseToken),
        "BAD_LEASE");
      const eventId = id(event.eventId);
      let success;
      try {
        check(["businessType", "parentOrderId", "subOrderId", "status"].every(k => Object.hasOwn(event, k))
          && item.attempts >= 1 && item.attempts <= 5 && Number.isFinite(Date.parse(item.leaseUntil)), "BAD_LEASE");
        success = (await journal.ingest(event, readOrder)) !== "failed";
      } catch {
        journal.issue(eventId, "READ_OR_DISPATCH_FAILED");
        success = false;
      }
      try {
        const receipt = await api(outbox + (success ? "/ack" : "/nack"), { eventId, leaseToken });
        check(success ? receipt.state === "acked" : ["retry", "dead"].includes(receipt.state), "BAD_RECEIPT");
        result[receipt.state]++;
        if (receipt.state === "dead") journal.issue(eventId, "SOURCE_DEAD");
      } catch (err) {
        if (err.status !== 409) {
          journal.issue(eventId, "RECEIPT_UNKNOWN");
          throw err;
        }
        journal.issue(eventId, "LEASE_CONFLICT");
        result.conflict++;
      }
    }
    return result;
  }

module.exports = { createConsumer, claimBatch };
