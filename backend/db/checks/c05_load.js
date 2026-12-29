"use strict";
// C05 local capacity harness. Loopback only. Open-loop arrival model.
// Traffic model (assumption, V1.4 s13): online users x 1 request / thinkSeconds = target RPS.
//   daily 500/10s = 50 RPS, peak 2000/10s = 200 RPS, burst 2000/4s = 500 RPS; stress levels above that
//   are only used to find where this local setup saturates.
// Request mix per 104 API calls (assumption): 6 customer login, 28 product browse, 6 quote-only,
//   4 customer order status, 4 runner trip status, and 4 fulfilment journeys x 14 calls = 56
//   (quote, order, pay, mock callback, customer detail, merchant ready, runner available list,
//    runner claim, runner detail, pickup, depart, upload proof, complete with proof, customer status).
// Each fulfilment journey uses its own runner identity from a pool, so the 5-order runner cap
//   does not turn into artificial capacity errors. The shared demo customer places all orders.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { fork, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID, createHash } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { createPool } = require("../pool");
const { createDal } = require("../dal");
const { migrate } = require("../migrate");

const { values } = parseArgs({
  options: Object.fromEntries(["out", "duration", "concurrency", "levels", "pgdata", "label"].map((k) => [k, { type: "string" }])),
});
const duration = Number(values.duration ?? 30);
const concurrency = Number(values.concurrency ?? 128);
const levels = (values.levels ?? "daily,peak,burst,stress800,stress1200").split(",");
const drill = values.label === "e11";
const models = {
  mid: { online: 1000, think: 10, rps: 100 },
  daily: { online: 500, think: 10, rps: 50 },
  peak: { online: 2000, think: 10, rps: 200 },
  burst: { online: 2000, think: 4, rps: 500 },
  stress800: { online: null, think: null, rps: 800 },
  stress1200: { online: null, think: null, rps: 1200 },
  stress1600: { online: null, think: null, rps: 1600 },
};
assert.ok(values.out && values.pgdata && levels.every((l) => models[l]));
const dbUrl = new URL(process.env.H404_PG_TEST_DATABASE_URL || "");
assert.equal(dbUrl.hostname, "127.0.0.1");
assert.equal(dbUrl.pathname, "/h404_pgtest_c05");
assert.equal(process.env.DATABASE_URL, process.env.H404_PG_TEST_DATABASE_URL);

const buyer = "mock-customer-usr_customer_demo";
const merchant = "mock-merchant-mer_hot_a";
const RUNNERS = 256;
const runnerTokens = Array.from({ length: RUNNERS }, (_, i) => "mock-runner-run_c05_" + String(i).padStart(3, "0"));
const basket = () => ({ channel: "hot_food", addressId: "addr_demo_001", items: [{ skuId: "sku_hot_a_800", quantity: 2 }] });

function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }
const pattern = [];
for (let i = 0; i < 6; i++) pattern.push("login");
for (let i = 0; i < 28; i++) pattern.push("browse");
for (let i = 0; i < 6; i++) pattern.push("quote");
for (let i = 0; i < 4; i++) pattern.push("status");
for (let i = 0; i < 4; i++) pattern.push("runnerTrips");
for (let i = 0; i < 4; i++) pattern.push("journey");
{
  // even spread: place each kind at fractional positions instead of grouping equal kinds
  const counts = {};
  for (const k of pattern) counts[k] = (counts[k] ?? 0) + 1;
  const placed = [];
  for (const [k, n] of Object.entries(counts)) for (let j = 0; j < n; j++) placed.push({ k, pos: (j + 0.5) / n + (hash(k) % 7) * 1e-4 });
  placed.sort((a, b) => a.pos - b.pos);
  pattern.length = 0;
  for (const x of placed) pattern.push(x.k);
}
const avgCalls = (6 + 28 + 6 + 4 + 4 + 4 * 14) / pattern.length;

const hz = Number(execFileSync("getconf", ["CLK_TCK"]));
const read = (p) => fs.readFileSync(p, "utf8").trim();
function proc(pid) {
  const f = read("/proc/" + pid + "/stat").split(") ").pop().split(" ");
  return { ticks: +f[11] + +f[12], rssKiB: Number(read("/proc/" + pid + "/status").match(/VmRSS:\s+(\d+)/)[1]) };
}
function hostCpu() {
  const f = read("/proc/stat").split("\n")[0].split(/\s+/).slice(1).map(Number);
  const idle = f[3] + f[4];
  return { idle, total: f.reduce((a, b) => a + b, 0) };
}

async function main() {
  const pool = createPool({ test: true });
  // Tag harness connections so pg_stat_activity counts only the API server pool.
  const db = createDal(pool);
  {
    const held = [];
    for (let i = 0; i < Number(process.env.PG_POOL_MAX ?? 5); i++) held.push(await pool.connect());
    for (const c of held) { await c.query("SET application_name='c05-harness'"); c.release(); }
  }
  await migrate(pool);
  const child = fork(path.join(__dirname, "../tests/a05_process.js"), ["public"], {
    env: { ...process.env, H404_WECHAT_LOGIN_MODE: "mock", H404_WECHAT_APP_SECRET: "", H404_MOCK_FIXTURES: "1", H404_DB_MODE: "postgres" },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const [port] = await once(child, "message", { signal: AbortSignal.timeout(20000) });
  const base = "http://127.0.0.1:" + port + "/api/v1";
  const poolMax = Number(process.env.PG_POOL_MAX ?? 5);
  try {
    await fetch(base + "/products?channel=hot_food", { headers: { authorization: "Bearer " + buyer } }).then((r) => r.json());
    await db.query("UPDATE skus SET stock_qty=100000000 WHERE inventory_mode='tracked'");
    const hashTok = (t) => createHash("sha256").update(t).digest("hex");
    for (const tok of runnerTokens) {
      const actor = tok.replace("mock-runner-", "");
      const user = "usr_" + actor;
      await db.query("INSERT INTO users(id,status) VALUES($1,'active') ON CONFLICT DO NOTHING", [user]);
      await db.query("INSERT INTO user_roles(id,user_id,role,scope_id) VALUES($1,$2,'runner','campus_demo') ON CONFLICT DO NOTHING", ["c05_" + actor, user]);
      await db.query("INSERT INTO runners(id,user_id,campus_id,status) VALUES($1,$2,'campus_demo','active') ON CONFLICT DO NOTHING", [actor, user]);
      await db.query("INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at) VALUES($1,$2,'mock','mock',true,now()+interval '2 days') ON CONFLICT DO NOTHING", [hashTok(tok), "c05_" + actor]);
    }
    const report = {
      label: values.label ?? "default",
      startedAt: new Date().toISOString(),
      duration, concurrency, poolMax,
      rateLimitPerMinute: Number(process.env.H404_PG_REQUESTS_PER_MINUTE ?? 60000),
      node: process.version,
      serverVersion: (await db.one("show server_version")).server_version,
      cpus: require("node:os").cpus().length,
      pattern, avgCallsPerOperation: avgCalls,
      stages: [],
    };
    // Preserve a bounded set across ramps. A stage change is not a new customer.
    const recentOrders = [];
    for (const level of levels) {
      const s = await stage(db, child, base, level, poolMax, recentOrders);
      report.stages.push(s);
      const { samples, topQueriesByTotalTime, topQueriesByMeanTime, ...rest } = s;
      console.log(JSON.stringify(rest));
      fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + "\n");
      if (drill && (s.stopped || s.failedOps || s.droppedOps || s.reads.p95>=500 || s.writes.p95>=1000 || s.overall.rps<0.95*s.targetRps)) break;
    }
    report.consistency = await consistency(db);
    console.log("consistency", JSON.stringify(report.consistency));
    fs.writeFileSync(values.out, JSON.stringify(report, null, 2) + "\n");
  } finally {
    if (child.exitCode === null) { const ex = once(child, "exit"); child.kill("SIGKILL"); await ex; }
    await pool.end();
  }
}

async function stage(db, child, base, level, poolMax, recentOrders) {
  const model = models[level];
  const targetRps = model.rps;
  const opRate = targetRps / avgCalls;
  const pgPid = Number(read(path.join(values.pgdata, "postmaster.pid")).split("\n")[0]);
  const stats = [];
  const samples = [];
  const previous = new Map();
  let last = performance.now();
  let hostPrev = hostCpu();
  const journeyErrors = {};
  let start = 0;
  const pending = new Set();
  async function sample() {
    const p = await db.one("SELECT count(*)::int connections, count(*) FILTER (WHERE state='active')::int active, count(*) FILTER (WHERE wait_event_type='Lock')::int lock_waiting FROM pg_stat_activity WHERE datname=current_database() AND application_name='h404-pg01'");
    const now = performance.now();
    const usage = (ids) => {
      let rssKiB = 0, ticks = 0;
      for (const id of ids) {
        try {
          const x = proc(id);
          rssKiB += x.rssKiB;
          ticks += x.ticks - (previous.get(id) ?? x.ticks);
          previous.set(id, x.ticks);
        } catch (e) { if (!["ENOENT", "ESRCH"].includes(e.code)) throw e; }
      }
      return { rssMiB: +(rssKiB / 1024).toFixed(1), cpuPercent: +((ticks * 100000) / hz / (now - last)).toFixed(1) };
    };
    let kids;
    try { kids = read("/proc/" + pgPid + "/task/" + pgPid + "/children").split(/\s+/).filter(Boolean).map(Number); }
    catch (e) { if (!["ENOENT","EACCES"].includes(e.code)) throw e; kids = null; }
    const h = hostCpu();
    const hostBusy = +((1 - (h.idle - hostPrev.idle) / Math.max(1, h.total - hostPrev.total)) * 100).toFixed(1);
    hostPrev = h;
    samples.push({ ms: Math.round(now - start), ...p, poolSaturated: p.connections >= poolMax, node: usage([child.pid]), postgres: kids ? usage([pgPid, ...kids]) : null, hostBusyPercent: hostBusy, inflight: pending.size });
    last = now;
  }
  async function call(name, token, p, body) {
    const t = performance.now();
    let error, data, status = 0;
    try {
      const res = await fetch(base + p, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "content-type": "application/json", "idempotency-key": randomUUID(), "x-request-id": "c05-load", ...(token ? { authorization: "Bearer " + token } : {}) },
        signal: AbortSignal.timeout(15000),
      });
      status = res.status;
      const j = await res.json();
      data = j.data;
      if (res.status !== 200) error = res.status + ":" + j.code;
    } catch (e) {
      error = e.name === "TimeoutError" ? "timeout" : "network:" + (e.cause?.code ?? e.name);
    } finally {
      stats.push({ name, ms: performance.now() - t, error, status });
    }
    if (error) throw Object.assign(new Error(error), { expected: true });
    return data;
  }
  const free = runnerTokens.slice();
  let journeysDone = 0;
  async function journey() {
    const runner = free.pop();
    if (!runner) { journeyErrors.no_free_runner = (journeyErrors.no_free_runner ?? 0) + 1; return; }
    try {
      const q = await call("quote", buyer, "/checkout/quote", basket());
      const o = await call("order", buyer, "/orders", { quoteId: q.quoteId, agreed: true });
      const pay = await call("pay", buyer, "/orders/" + o.orderId + "/pay", { payChannel: "wechat_mock" });
      await call("callback", buyer, "/mock/payments/" + pay.paymentId + "/succeed", {});
      const d = await call("detail", buyer, "/orders/" + o.orderId);
      recentOrders.push(o.orderId);
      if (recentOrders.length > 500) recentOrders.shift();
      const mo = d.merchantOrders[0].merchantOrderId;
      await call("merchantReady", merchant, "/merchant/orders/" + mo + "/ready", {});
      const av = await call("runnerAvailable", runner, "/deliveries/available?channel=hot_food");
      const task = av.items.find((x) => x.orderId === o.orderId);
      if (!task) throw Object.assign(new Error("task_not_listed"), { expected: true, harness: true });
      const tp = "/deliveries/" + task.taskId;
      await call("claim", runner, tp + "/claim", {});
      const td = await call("runnerDetail", runner, tp);
      await call("pickup", runner, tp + "/pickup", { merchantOrderId: mo, orderNo: d.orderNo });
      await call("depart", runner, tp + "/depart", {});
      const proof = await call("upload", runner, "/uploads/delivery-proof", {
        taskId: task.taskId, contentType: "image/png",
        dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
      });
      await call("complete", runner, tp + "/items/" + td.items[0].itemId + "/complete", { proofPhotoUrl: proof.proofPhotoUrl });
      await call("status", buyer, "/orders/" + o.orderId);
      journeysDone++;
    } finally {
      free.push(runner);
    }
  }
  async function operation(i) {
    if (drill && i % pattern.length === pattern.indexOf("browse")) return call("admin","mock-admin-adm_demo","/admin/merchants");
    const kind = pattern[i % pattern.length];
    if (kind === "login") return call("login", null, "/auth/wechat", { code: "customer" });
    if (kind === "browse") return call("products", buyer, "/products?channel=" + (i % 2 ? "hot_food" : "convenience"));
    if (kind === "quote") return call("quote", buyer, "/checkout/quote", basket());
    if (kind === "runnerTrips") return call("runnerTrips", runnerTokens[i % RUNNERS], "/deliveries/trips");
    if (kind === "status") {
      const id = recentOrders.length ? recentOrders[i % recentOrders.length] : null;
      return id ? call("status", buyer, "/orders/" + id) : call("orderList", buyer, "/orders");
    }
    return journey();
  }
  let dropped = 0, failedOps = 0, scheduled = 0;
  await db.query("SELECT pg_stat_statements_reset()");
  start = performance.now();
  await sample();
  const span = drill ? (level === "peak" ? 1200 : 30) : duration;
  const total = Math.ceil(span * opRate);
  let since = start, offset = 0, stopped = null;
  for (let i = 0; i < total; i++) {
    const delay = start + (i * 1000) / opRate - performance.now();
    if (delay > 0) await sleep(delay);
    if (performance.now() - last >= 1000) await sample();
    if (drill && performance.now()-since >= 5000) {
      const window = stats.slice(offset);
      const read = summary(window.filter(r=>isRead(r)),5);
      const write = summary(window.filter(r=>!isRead(r)),5);
      const rss = samples.at(-1).node.rssMiB;
      console.log("WINDOW",level,Math.round((performance.now()-start)/1000),window.length,read.p95,write.p95,rss);
      if (read.p95>=500 || write.p95>=1000 || dropped || failedOps ||
          rss>1024 || window.some(r=>r.error) || window.length < targetRps*4) {
        stopped="latency/error/resource/throughput";
        break;
      }
      since=performance.now(); offset=stats.length;
    }
    scheduled++;
    if (pending.size >= concurrency) { dropped++; continue; }
    const task = operation(i).catch((e) => {
      failedOps++;
      if (e.harness) journeyErrors[e.message] = (journeyErrors[e.message] ?? 0) + 1;
      else if (!e.expected) journeyErrors[String(e.message).slice(0, 80)] = (journeyErrors[String(e.message).slice(0, 80)] ?? 0) + 1;
    }).finally(() => pending.delete(task));
    pending.add(task);
  }
  const offeredSeconds = (performance.now()-start)/1000;
  await Promise.all(pending);
  if (!stopped) await sleep(Math.max(0, start + span * 1000 - performance.now()));
  const seconds = (performance.now() - start) / 1000;
  await sample();
  const qbase = "FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND query NOT ILIKE '%pg_stat%' ";
  const slow = await db.many("SELECT calls, round(total_exec_time::numeric,1) total_ms, round(mean_exec_time::numeric,2) mean_ms, round(max_exec_time::numeric,2) max_ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 160) query " + qbase + "ORDER BY total_exec_time DESC LIMIT 8").catch((e) => [{ error: e.code }]);
  const slowest = await db.many("SELECT calls, round(mean_exec_time::numeric,2) mean_ms, round(max_exec_time::numeric,2) max_ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 160) query " + qbase + "AND calls>=5 ORDER BY mean_exec_time DESC LIMIT 5").catch((e) => [{ error: e.code }]);
  function summary(rows,elapsed=seconds) {
    const times = rows.map((r) => r.ms).sort((a, b) => a - b);
    const p = (q) => (times.length ? +times[Math.min(times.length - 1, Math.ceil(q * times.length) - 1)].toFixed(2) : null);
    const errors = rows.filter((r) => r.error);
    return {
      requests: rows.length,
      rps: +(rows.length / elapsed).toFixed(2),
      errorRate: rows.length ? +(errors.length / rows.length).toFixed(5) : null,
      errors: Object.fromEntries(Object.entries(Object.groupBy(errors, (r) => r.error)).map(([k, v]) => [k, v.length])),
      p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1),
    };
  }
  const peak = (f) => Math.max(...samples.map(f));
  function isRead(r) { return ["orderList","admin","products", "status", "runnerTrips", "detail", "runnerAvailable", "runnerDetail", "login"].includes(r.name); }
  const reads=stats.filter(isRead);
  const writes = stats.filter((r) => ["quote", "order", "pay", "callback", "merchantReady", "claim", "pickup", "depart", "upload", "complete"].includes(r.name));
  return {
    stopped, offeredSeconds, span, level, ...model, targetRps, seconds: +seconds.toFixed(2), scheduledOps: scheduled, droppedOps: dropped, failedOps, journeysDone,
    journeyErrors,
    overall: summary(stats),
    reads: summary(reads),
    writes: summary(writes),
    byRequest: Object.fromEntries(Object.entries(Object.groupBy(stats, (r) => r.name)).map(([k, v]) => [k, summary(v)])),
    peaks: {
      connections: peak((s) => s.connections), active: peak((s) => s.active), lockWaiting: peak((s) => s.lock_waiting),
      poolSaturatedSamples: samples.filter((s) => s.poolSaturated).length, samples: samples.length,
      inflightOps: peak((s) => s.inflight),
      nodeCpuPercent: peak((s) => s.node.cpuPercent), nodeRssMiB: peak((s) => s.node.rssMiB),
      pgCpuPercent: samples.every(s => s.postgres) ? peak(s => s.postgres.cpuPercent) : null,
      pgRssMiB: samples.every(s => s.postgres) ? peak(s => s.postgres.rssMiB) : null,
      hostBusyPercent: peak((s) => s.hostBusyPercent),
    },
    topQueriesByTotalTime: slow,
    topQueriesByMeanTime: slowest,
    samples,
  };
}

async function consistency(db) {
  const q = async (sql) => db.one(sql);
  const out = {};
  out.orders = await q("SELECT count(*)::int total, count(*) FILTER (WHERE payment_status='paid')::int paid, count(*) FILTER (WHERE fulfillment_status='delivered')::int delivered FROM orders");
  out.paymentsSucceeded = (await q("SELECT count(*)::int n FROM payments WHERE status='succeeded'")).n;
  out.paymentAmountMismatch = (await q("SELECT count(*)::int n FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.status='succeeded' AND p.amount_fen<>o.total_fen")).n;
  out.paidWithoutSucceededPayment = (await q("SELECT count(*)::int n FROM orders o WHERE o.payment_status='paid' AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.status='succeeded')")).n;
  out.duplicateSucceededPayments = (await q("SELECT count(*)::int n FROM (SELECT order_id FROM payments WHERE status='succeeded' AND order_id IS NOT NULL GROUP BY order_id HAVING count(*)>1) x")).n;
  out.negativeStock = (await q("SELECT count(*)::int n FROM skus WHERE stock_qty<0")).n;
  out.skuStock = await db.many("SELECT id, stock_qty FROM skus WHERE id='sku_hot_a_800'");
  out.reservations = await db.many("SELECT status, count(*)::int n, coalesce(sum(quantity),0)::int qty FROM inventory_reservations GROUP BY status ORDER BY status");
  out.runnerPayable = await q("SELECT count(*)::int n, coalesce(sum(amount_fen),0)::int fen FROM settlement_entries WHERE entry_type='runner_payable'");
  out.deliveredTasks = (await q("SELECT count(*)::int n FROM delivery_tasks WHERE status='delivered'")).n;
  out.duplicateRunnerPayable = (await q("SELECT count(*)::int n FROM (SELECT business_ref_id FROM settlement_entries WHERE entry_type='runner_payable' GROUP BY business_ref_id HAVING count(*)>1) x")).n;
  out.runnerPayableNot150 = (await q("SELECT count(*)::int n FROM settlement_entries WHERE entry_type='runner_payable' AND amount_fen<>150")).n;
  out.ledgerByType = await db.many("SELECT entry_type, count(*)::int n, sum(amount_fen)::bigint fen FROM settlement_entries GROUP BY entry_type ORDER BY entry_type");
  out.tasksByStatus = await db.many("SELECT status, count(*)::int n FROM delivery_tasks GROUP BY status ORDER BY status");
  return out;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
