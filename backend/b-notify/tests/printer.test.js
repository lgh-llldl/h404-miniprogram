"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { setup, single } = require("./helpers");
const { render } = require("../printer");

test("T35 mixed acceptance, shop separation, explicit authorized copies, replay and restart", async t => {
  const { w, api, manual, paid, handles: h, person, worker, file } = await setup(t);
  await manual("b");
  const { shops, orderId } = await paid();
  const order = await api("customer", "/orders/" + orderId);
  await w.sync();
  const [a] = w.printStatus(h.a);
  assert.equal(a.status, "printed");
  assert.deepEqual(w.printStatus(h.b), []);
  await api("b", "/merchant/orders/" + shops.mer_hot_b + "/accept", {});
  await w.sync();
  const [b] = w.printStatus(h.b);
  const ticket = await w.preview(h.a, a.jobId);
  assert.match(ticket, /跨店测试 A/);
  assert.doesNotMatch(ticket, /跨店测试 B|未定义/);
  assert.match(await w.preview(h.b, b.jobId), /跨店测试 B/);
  assert.equal(w.printStatus(h.admin).length, 2);
  assert.throws(() => w.printStatus(h.r1), /FORBIDDEN/);
  await assert.rejects(w.preview(h.b, a.jobId), /FORBIDDEN/);
  const request = { reason: "卡纸", confirm: true, requestId: "copy_1" };
  await assert.rejects(w.reprint(h.a, a.jobId, request), /FORBIDDEN/);
  person("a").canReprint = true;
  await assert.rejects(w.reprint(h.a, b.jobId, request), /FORBIDDEN/);
  await assert.rejects(w.reprint(h.a, a.jobId, { ...request, confirm: false }), /INVALID_REPRINT/);
  await assert.rejects(w.reprint(h.a, a.jobId, { ...request, reason: "" }), /INVALID_REPRINT/);
  const copy = await w.reprint(h.a, a.jobId, request);
  assert.equal(await w.reprint(h.a, a.jobId, request), copy);
  assert.match(await w.preview(h.a, copy), /补打，非新增订单/);
  assert.equal(w.printStatus(h.a)[1].operator, "staff_a");
  assert.equal(w.printStatus(h.a)[1].reason, "卡纸");
  const state = JSON.parse(fs.readFileSync(file));
  assert.equal(order.displayOrderNo, "500");
  for (const receipt of [ticket, await w.preview(h.b, b.jobId), await w.preview(h.a, copy)]) {
    assert.ok(receipt.split("\n").includes("订单号  " + order.displayOrderNo));
    assert.ok(receipt.split("\n").includes("营业日  " + order.businessDate));
    assert.ok(!receipt.includes(order.orderNo));
  }
  assert.match(ticket, /送达    /);
  assert.doesNotMatch(ticket, /取餐码/);
  state.cursor = null; // replay entire isolated outbox after process restart
  fs.writeFileSync(file, JSON.stringify(state));
  const fresh = worker();
  await fresh.sync();
  assert.equal(fresh.printStatus(h.admin).length, 3);
  assert.equal(await fresh.reprint(h.a, a.jobId, request), copy);
});

test("convenience never creates printer jobs", async t => {
  const { paid, w, handles: h } = await setup(t);
  await paid([], { channel: "convenience", items: [{ skuId: "shop-noodles::普通桶", quantity: 3 }], noodleQty: 2 });
  await w.sync();
  assert.deepEqual(w.printStatus(h.store), []);
});

for (const outcomes of [["not_printed", "printed"], ["timeout", "printed"],
  ["timeout", "timeout", "not_printed", "printed"]]) {
  test("receipt recovery " + outcomes.join("/"), async t => {
    const calls = [];
    const { paid, w, handles, worker } = await setup(t, {
      simulatePrint: call => { calls.push(call); return outcomes[calls.length - 1]; }
    });
    await paid(single);
    await w.sync();
    const fresh = worker();
    for (let i = 1; i <= outcomes.length; i++) await fresh.sync();
    assert.deepEqual(calls.map(x => x.action), outcomes.map((_, i) => outcomes[i - 1] === "timeout" ? "query" : "submit"));
    assert.equal(new Set(calls.map(x => x.jobId)).size, 1);
    const [job] = fresh.printStatus(handles.a);
    assert.equal(job.status, "printed");
    assert.equal(job.history.at(-1).status, "printed");
  });
}

test("manual rejection never produces a ticket", async t => {
  const { paid, manual, api, w, handles } = await setup(t);
  await manual("a");
  const { shops } = await paid(single);
  await api("a", "/merchant/orders/" + shops.mer_hot_a + "/reject", { reason: "缺货" });
  await w.sync();
  assert.deepEqual(w.printStatus(handles.admin), []);
});

test("receipt uses issued number across Beijing midnight, overflow and legacy fallback", () => {
  const { memory, label } = require("../../mock/lib/display");
  const job = { merchantId: "mer_hot_a", merchantOrderId: "mo_a", orderId: "ord" };
  const view = { orderId: "ord", orderNo: "H-ORIGINAL", channel: "hot_food", merchantOrders: [job],
    items: [{ merchantId: "mer_hot_a", quantity: 1, name: "跨店测试 A 8.00", skuId: "sku_hot_a_800" }] };
  const counters = new Map();
  const midnight = Date.parse("2026-05-31T16:00:00Z");
  const before = memory(counters, view.channel, midnight - 1);
  const after = memory(counters, view.channel, midnight);
  function verify(fields, number, day) {
    const lines = render(job, {...view, ...fields}).split("\n");
    assert.deepEqual(lines.filter(l => l.startsWith("订单号")), ["订单号  " + number]);
    if (day) assert.ok(lines.includes("营业日  " + day));
  }
  verify(after, "500", "2026-06-01");
  verify(before, "500", "2026-05-31");
  for (const [n, expected] of [[499,"999"],[500,"1500"],[4999,"9999"],[5000,"H-ORIGINAL"]])
    verify(label(view.channel, after.businessDate, n), expected, after.businessDate);
  verify({}, "H-ORIGINAL");
  assert.throws(() => render(job, {...view, channel:"convenience"}), /STORE_MISMATCH/);
});

test("template filters free text and rejects mismatched SKUs", () => {
  const job = { merchantId: "mer_hot_a", merchantOrderId: "mo_a", orderId: "ord" };
  const view = { orderId: "ord", orderNo: "ORD202612270001", address: { buildingHint: "1号楼", roomNo: "312", bedLabel: "2号床", contactName: "张三", contactPhone: "13800000000" },
    merchantOrders: [{ ...job }],
    items: [{ merchantId: "mer_hot_a", quantity: 1, name: "跨店测试 A 8.00", skuId: "sku_hot_a_800",
      remark: "少辣，张三，寝室312，13800000000，床位上铺，会员，<script>，其他店商品" }] };
  const text = render(job, view);
  assert.match(text, /订单号  ORD202612270001/);
  assert.match(text, /送达    1号楼 312寝 2号床/);
  assert.match(text, /少辣/);
  assert.doesNotMatch(text, /张三|138|会员|script|其他店|上铺/);
  view.items[0].skuId = "sku_hot_b_800";
  assert.throws(() => render(job, view), /BAD_STORE_LINE/);
});

test("cancellation between attempts stops the kitchen job without another submission", async () => {
  const { createPrinter } = require("../printer");
  let count = 0;
  const job = { status: "retryable", merchantId: "mer_hot_a", merchantOrderId: "mo_a", orderId: "ord", history: [] };
  const printer = createPrinter({
    journal: { printJobs: () => [job], savePrint: () => {} },
    readOrder: async () => ({ orderId: "ord", paymentStatus: "paid", fulfillmentStatus: "cancelled" }),
    simulate: () => { count++; }
  });
  await printer.drain();
  assert.equal(job.status, "cancelled");
  assert.equal(count, 0);
});

test("hung mock returns unknown, queries receipt and does not blindly submit again", async t => {
  const calls = [];
  const { paid, w, handles } = await setup(t, { simulatePrint: input => {
    calls.push(input);
    return input.action === "submit" ? new Promise(() => {}) : "printed";
  } });
  await paid(single);
  await w.sync();
  assert.equal(w.printStatus(handles.a)[0].status, "unknown");
  assert.match(calls[0].ticket, /下单 未提供/);
  assert.doesNotMatch(calls[0].ticket, /接单 未提供/);
  await w.sync();
  assert.deepEqual(calls.map(x => x.action), ["submit", "query"]);
  assert.equal(w.printStatus(handles.a)[0].status, "printed");
});
