"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createConsumer } = require("..");

Object.assign(process.env, {
  H404_MOCK_HOST: "127.0.0.1", H404_DB_MODE: "memory",
  H404_PAYMENT_PROVIDER: "mock", H404_LIVE_PAYMENT_ENABLED: "0"
});
const root = path.resolve(process.env.B021_BASE || path.join(__dirname, "../../.."));
const { start } = require(path.join(root, "backend/mock/server.js"));
const { validate } = require(path.join(root, "backend/mock/lib/schema.js"));
const schema = require(path.join(root, "docs/contracts/schemas/event-envelope.schema.json"));
const sample = name => require(path.join(root, "docs/contracts/samples/" + name + ".json"));
const user = "usr_customer_demo";
const tokens = {
  customer: "mock-customer-" + user, admin: "mock-admin-adm_demo", a: "mock-merchant-mer_hot_a",
  b: "mock-merchant-mer_hot_b", store: "mock-merchant-mer_conv",
  r1: "mock-runner-run_demo_001", r2: "mock-runner-run_demo_002"
};
const cross = ["sku_hot_a_800", "sku_hot_b_800"];
const single = ["sku_hot_test_1500"];

function sandbox(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "h404-b021-"));
  const file = path.join(folder, "state.json");
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(folder);
  });
  const directory = { sessions: new Map(), grants: new Map(), customers: new Map() };
  const handles = {};
  const add = (key, role, id, attrs) => {
    const handle = Object.freeze({});
    handles[key] = handle;
    directory.sessions.set(handle, { active: true, id, role, ...attrs });
  };
  add("owner", "owner", "lead");
  add("admin", "admin", "ops", { audit: true });
  add("customer", "customer", user);
  add("other", "customer", "usr_other");
  for (const [key, merchantId] of [["a", "mer_hot_a"], ["b", "mer_hot_b"], ["store", "mer_conv"]]) {
    add(key, "merchant", "staff_" + key, { merchantId, onDuty: true });
  }
  const valid = { onDuty: true, canDeliver: true, load: 0, campusId: "campus_demo", channels: ["hot_food", "convenience"] };
  add("r1", "runner", "run_demo_001", valid);
  add("r2", "runner", "run_demo_002", valid);
  for (const [key, override] of Object.entries({
    away: { campusId: "elsewhere" }, off: { onDuty: false }, inactive: { active: false },
    wrong: { channels: [] }, blocked: { canDeliver: false }, full: { load: 5 },
    mixed: { load: 1, tripChannel: "convenience" }
  })) add(key, "runner", key, { ...valid, ...override });
  return { file, directory, handles, person: key => directory.sessions.get(handles[key]) };
}

async function setup(t, options = {}) {
  const ctx = sandbox(t);
  const server = await start(0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  assert.equal(server.address().address, "127.0.0.1");
  const origin = "http://127.0.0.1:" + server.address().port;
  async function api(role, endpoint, body, expected = 200, key = randomUUID()) {
    const res = await fetch(origin + "/api/v1" + endpoint, {
      method: body ? (endpoint.endsWith("accept-mode") ? "PATCH" : "POST") : "GET",
      headers: { Authorization: "Bearer " + tokens[role], "Idempotency-Key": key, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000), redirect: "error"
    });
    const json = await res.json();
    assert.equal(res.status, expected, endpoint + " " + json.code);
    if (expected !== 200) return json.code;
    assert.equal(json.code, "OK");
    return json.data;
  }
  // This is always the private ephemeral server started above, never the user's running Mock.
  await api("admin", "/mock/reset", {});
  const settings = { mode: "mock", origin, actorId: "adm_demo", token: tokens.admin,
    pageSize: 2, file: ctx.file, directory: ctx.directory, ...options };
  const worker = () => createConsumer(settings);
  const w = worker();
  const manual = async (...shops) => {
    for (const s of shops) await api(s, "/merchant/settings/accept-mode", { acceptMode: "manual" });
  };
  async function paid(skus = cross, opts = {}) {
    const quote = await api("customer", "/checkout/quote", { channel: "hot_food", addressId: "addr_demo_001",
      items: skus.map(skuId => ({ skuId, quantity: 1 })), ...opts });
    const { orderId } = await api("customer", "/orders", { quoteId: quote.quoteId, agreed: true });
    ctx.directory.customers.set(orderId, user);
    const { paymentId } = await api("customer", "/orders/" + orderId + "/pay", { payChannel: "wechat_mock" });
    await api("customer", "/mock/payments/" + paymentId + "/succeed", {});
    const order = await api("customer", "/orders/" + orderId);
    const shops = Object.fromEntries(order.merchantOrders.map(row => [row.merchantId, row.merchantOrderId]));
    return { orderId, paymentId, shops, quote };
  }
  const events = async role => {
    const { items } = await api(role, "/events/outbox?pageSize=50");
    for (const e of items) assert.deepEqual(validate(schema, e), []);
    return items;
  };
  return { ...ctx, origin, api, paid, manual, worker, settings, w, events,
    trace: orderId => w.trace(ctx.handles.admin, orderId), box: key => w.inbox(ctx.handles[key]) };
}

function evidence(name, value) {
  if (process.env.B021_EVIDENCE) {
    fs.writeFileSync(path.join(process.env.B021_EVIDENCE, name + ".json"), JSON.stringify(value, null, 2) + "\n");
  }
}

module.exports = { setup, sandbox, sample, user, cross, single, tokens, evidence, root, start };
