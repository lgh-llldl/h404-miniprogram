"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const http = require("node:http");
const { setup, single } = require("./helpers");
const { createXpyunSimulation } = require("../xpyun-simulation");

async function fixture(t, reply, timeout) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const method = req.url.split("/").pop();
    calls.push({ method, body });
    const data = reply(method, body);
    if (data !== undefined) res.end(JSON.stringify({ code: 0, data }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { calls, ...createXpyunSimulation({ port: server.address().port, sn: "TEST123", merchantId: "mer_hot_a", timeout }) };
}

test("Xprinter simulation: order through receipt, restart, pending, confirmation and concurrent copy", async t => {
  let done = false;
  const f = await fixture(t, m => m === "print" ? "ref123" : done);
  const { paid, w, worker, handles, person, api } = await setup(t, { simulatePrint: f.simulatePrint });
  const { orderId } = await paid(single);
  const view = await api("customer", "/orders/" + orderId);
  await w.sync();
  const [job] = w.printStatus(handles.a);
  assert.equal(job.status, "unknown");
  assert.ok(!JSON.stringify(job).includes("ref123"));
  const fresh = worker();
  await fresh.sync();
  assert.equal(fresh.printStatus(handles.a)[0].status, "unknown");
  done = true;
  await fresh.sync();
  assert.equal(fresh.printStatus(handles.a)[0].status, "printed");
  assert.deepEqual(f.calls.map(c => c.method), ["print", "queryOrderState", "queryOrderState"]);
  assert.equal(f.calls[1].body.orderId, "ref123");
  const b = f.calls[0].body;
  assert.ok(view.displayOrderNo && b.content.includes("订单号  " + view.displayOrderNo));
  assert.ok(!JSON.stringify(b).includes(orderId));
  assert.doesNotMatch(b.content, /备注|批次|送达|子单/);
  assert.equal(b.sign, createHash("sha1").update("simulationfixture" + b.timestamp).digest("hex"));
  person("a").canReprint = true;
  const send = () => fresh.reprint(handles.a, job.jobId, { confirm: true, reason: "卡纸", requestId: "copy1" });
  const pending = send();
  await assert.rejects(send(), /SYNC_IN_PROGRESS/);
  const copyId = await pending;
  assert.equal(await send(), copyId);
  assert.equal(f.calls.length, 4);
  assert.notEqual(f.calls[3].body.idempotent, b.idempotent);
});

test("timeout without reference cannot resubmit even after consumer restart", async t => {
  const f = await fixture(t, () => undefined, 100);
  const { paid, w, worker, handles } = await setup(t, { simulatePrint: f.simulatePrint });
  await paid(single);
  await w.sync();
  const fresh = worker();
  await fresh.sync();
  assert.equal(fresh.printStatus(handles.a)[0].status, "unknown");
  assert.equal(f.calls.length, 1);
});

test("binding, faults, wrong merchant and store isolation", async t => {
  const values = [{ success: ["TEST123"], fail: ["TEST123"] }, { success: ["TEST123"], fail: [] }, 0, 1, 2, "1"];
  const f = await fixture(t, () => values.shift());
  assert.equal(await f.bind(), false);
  assert.equal(await f.bind(), true);
  for (const expected of ["offline","online","fault","unknown"]) assert.equal(await f.status(), expected);
  await f.simulatePrint({ channel: "convenience", merchantId: "mer_hot_a", action: "submit", jobId: "1" });
  await f.simulatePrint({ channel: "hot_food", merchantId: "mer_hot_b", action: "submit", jobId: "1" });
  assert.equal(f.calls.length, 6);
});
