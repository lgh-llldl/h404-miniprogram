"use strict";
// 3000 DAU. Aggregate arrival model, not 2000 independent logins.
// daily 500/10s, peak 2000/10s, burst 2000/4s. Each 20 calls:
// 10 catalog reads, 2 plan reads, 1 quote-only, 1 claim and a 6-call checkout.
// Concurrency caps outstanding journeys. Missed arrivals are counted, never queued.
const fs = require("node:fs"),
  assert = require("node:assert/strict");
const { parseArgs } = require("node:util");
const { setTimeout: sleep } = require("node:timers/promises");
const { execFileSync } = require("node:child_process");
const {
  buyer,
  admin,
  merchant,
  hot,
  shop,
  basket,
} = require("../tests/a10_fixture");
const { values } = parseArgs({
  options: Object.fromEntries(
    ["out", "duration", "concurrency", "levels"].map((k) => [
      k,
      { type: "string" },
    ]),
  ),
});
const duration = Number(values.duration ?? 10),
  concurrency = Number(values.concurrency ?? 32);
const levels = (values.levels ?? "daily,peak,burst").split(",");
const models = { daily: [500, 10], peak: [2000, 10], burst: [2000, 4] };
assert.ok(
  values.out &&
    levels.every((k) => Object.hasOwn(models, k)) &&
    Number.isSafeInteger(duration) &&
    duration > 0 &&
    Number.isSafeInteger(concurrency) &&
    concurrency > 0,
);
const hz = Number(execFileSync("getconf", ["CLK_TCK"]));
const read = (path) => fs.readFileSync(path, "utf8").trim();
function proc(pid) {
  const fields = read("/proc/" + pid + "/stat")
    .split(") ")
    .pop()
    .split(" ");
  return {
    ticks: +fields[11] + +fields[12],
    rssKiB: Number(read("/proc/" + pid + "/status").match(/VmRSS:\s+(\d+)/)[1]),
  };
}
async function stage({ db, pid, api }, level) {
  const [online, thinkSeconds] = models[level],
    targetRps = online / thinkSeconds;
  const pg = Number(
    read("/workspace/h404-a10-pgdata/postmaster.pid").split("\n")[0],
  );
  const samples = [],
    previous = new Map(),
    stats = [],
    pending = new Set();
  let last = performance.now();
  async function sample() {
    const pool = await db.one(
      "SELECT count(*)::int connections,count(*) FILTER(WHERE state='active')::int active FROM pg_stat_activity WHERE datname=current_database() AND application_name='h404-pg01' AND pid<>pg_backend_pid()",
    );
    const now = performance.now();
    function usage(ids) {
      let rssKiB = 0,
        ticks = 0;
      for (const id of ids) {
        try {
          const p = proc(id);
          rssKiB += p.rssKiB;
          ticks += p.ticks - (previous.get(id) ?? p.ticks);
          previous.set(id, p.ticks);
        } catch (e) {
          if (e.code !== "ENOENT" && e.code !== "ESRCH") throw e;
        }
      }
      return { rssKiB, cpuPercent: (ticks * 100000) / hz / (now - last) };
    }
    const node = usage([pid()]),
      postgres = usage([
        pg,
        ...read("/proc/" + pg + "/task/" + pg + "/children")
          .split(/\s+/)
          .map(Number),
      ]);
    samples.push({ ms: now - start, ...pool, node, postgres });
    last = now;
  }
  async function call(name, ...args) {
    const t = performance.now();
    let error;
    try {
      return await api(...args);
    } catch (e) {
      error = e.message.match(/^\d{3}/)?.[0] ?? e.name;
      throw e;
    } finally {
      stats.push({ name, ms: performance.now() - t, error });
    }
  }
  async function journey(i) {
    const slot = i % 15;
    if (slot < 10)
      return call(
        "products",
        buyer,
        "/products?channel=" + (slot % 3 ? hot : shop),
      );
    if (slot < 12) return call("plans", buyer, "/membership/plans");
    if (slot === 12)
      return call("claim", admin, "/events/outbox/claim", { pageSize: 5 });
    const { quoteId } = await call("quote", buyer, "/checkout/quote", basket());
    if (slot === 13) return;
    const { orderId } = await call("order", buyer, "/orders", { quoteId });
    const { paymentId } = await call(
      "pay",
      buyer,
      "/orders/" + orderId + "/pay",
      { payChannel: "wechat_mock" },
    );
    await call(
      "callback",
      buyer,
      "/mock/payments/" + paymentId + "/succeed",
      {},
    );
    const { merchantOrders } = await call(
      "detail",
      buyer,
      "/orders/" + orderId,
    );
    await call(
      "accept",
      merchant,
      "/merchant/orders/" + merchantOrders[0].merchantOrderId + "/accept",
      {},
    );
  }
  const start = performance.now();
  await sample();
  let dropped = 0,
    failedJourneys = 0;
  for (let i = 0; i < (duration * targetRps * 15) / 20; i++) {
    const delay = start + (i * 20000) / 15 / targetRps - performance.now();
    if (delay > 0) await sleep(delay);
    if (performance.now() - last >= 500) await sample();
    if (
      pending.size >= concurrency ||
      performance.now() - start >= duration * 1000
    ) {
      dropped++;
      continue;
    }
    const task = journey(i)
      .catch(() => {
        failedJourneys++;
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
  await sleep(Math.max(0, start + duration * 1000 - performance.now()));
  const seconds = (performance.now() - start) / 1000;
  await sample();
  function summary(rows) {
    const times = rows.map((r) => r.ms).sort((a, b) => a - b);
    const p = (q) => times[Math.ceil(q * times.length) - 1] ?? null;
    const errors = rows.filter((r) => r.error);
    return {
      requests: rows.length,
      rps: rows.length / seconds,
      errorRate: rows.length ? errors.length / rows.length : null,
      errors: Object.fromEntries(
        Object.entries(Object.groupBy(errors, (r) => r.error)).map(([k, v]) => [
          k,
          v.length,
        ]),
      ),
      p50: p(0.5),
      p95: p(0.95),
      p99: p(0.99),
    };
  }
  const peaks = {};
  for (const k of ["connections", "active"])
    peaks[k] = Math.max(...samples.map((s) => s[k]));
  for (const k of ["node", "postgres"])
    for (const metric of ["rssKiB", "cpuPercent"])
      peaks[k + metric] = Math.max(...samples.map((s) => s[k][metric]));
  return {
    level,
    online,
    thinkSeconds,
    targetRps,
    seconds,
    dropped,
    failedJourneys,
    overall: summary(stats),
    byRequest: Object.fromEntries(
      Object.entries(Object.groupBy(stats, (r) => r.name)).map(([k, v]) => [
        k,
        summary(v),
      ]),
    ),
    peaks,
    samples,
  };
}
require("./a10_runtime")(async (ctx) => {
  const report = {
    dau: 3000,
    duration,
    concurrency,
    model:
      "online / thinkSeconds = target RPS; shared fixture identities; 50% products, 10% plans, 10% quote, 5% each order/pay/callback/detail/accept/claim. Latency ms. PG RSS sums shared pages repeatedly; CPU 100% per core. Run alone.",
    stages: [],
  };
  console.log(report.model, report.dau, "DAU");
  await ctx.db.query(
    "UPDATE skus SET stock_qty=1000000 WHERE id='sku_hot_a_800'",
  );
  for (const level of levels) {
    const result = await stage(ctx, level);
    result.cumulative = await ctx.db.one(`SELECT
      (SELECT count(*)::int FROM orders) orders,
      (SELECT count(*)::int FROM payments WHERE status='succeeded') paid,
      (SELECT count(*)::int FROM merchant_orders WHERE kitchen_status='accepted') accepted,
      (SELECT count(*)::int FROM delivery_tasks) tasks,
      (SELECT count(*)::int FROM outbox_events WHERE event_type='print.requested') print_requests,
      (SELECT count(*)::int FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.amount_fen<>o.total_fen) mismatches`);
    report.stages.push(result);
    const { samples, ...summary } = result;
    console.log(JSON.stringify(summary));
    fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + "\n");
  }
}).catch((e) => {
  console.error(
    e.code || e.name,
    e.stack.split("\n").filter((l) => l.startsWith("    at")),
  );
  process.exitCode = 1;
});
