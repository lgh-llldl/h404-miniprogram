"use strict";

const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");

const { isolated } = require("./isolated");

const shop = "convenience";
const hot = "hot_food";
const purchases = "/membership/purchases";

async function setup(t) {
  const { db, schema, pool } = await isolated(t);
  let child, port;
  async function stop() {
    if (child && child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  async function restart() {
    await stop();
    child = fork(require.resolve("./a03_process"), [schema], {
      env: { ...process.env, H404_DB_MODE: "postgres" },
    });
    [port] = await once(child, "message", { signal: AbortSignal.timeout(10000) });
  }
  t.after(stop);
  await restart();
  async function api(path, body, expected = "OK", admin = false, headers = {}) {
    const res = await fetch("http://127.0.0.1:" + port + "/api/v1" + path, {
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
      headers: {
        authorization: "Bearer mock-" + (admin ? "admin-adm_demo" : "customer-usr_customer_demo"),
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
        ...headers,
      },
    });
    const json = await res.json();
    if (!expected) return json;
    assert.equal(json.code, expected, JSON.stringify(json));
    return json.data;
  }
  const quote = (noodleQty = 1, buyPass = false, quantity = 2) =>
    api("/checkout/quote", {
      channel: shop,
      addressId: "addr_demo_001",
      items: [{ skuId: "shop-noodles::普通桶", quantity }],
      noodleQty,
      buyPass,
      totalFen: 1,
      deliveryFeeFen: 99,
      remainingFreeNoodleUses: 999,
    });
  const order = (q, code) => api("/orders", { quoteId: q.quoteId, agreed: true, totalFen: 1 }, code);
  const prepare = (path) => api(path + "/pay", { payChannel: "wechat_mock", amountFen: 1 });
  const callback = (p, outcome = "succeed", code) =>
    api("/mock/payments/" + p.paymentId + "/" + outcome, {}, code);
  async function buy(channel) {
    const p = await api(purchases, { channel, agreed: true });
    const pay = await prepare(purchases + "/" + p.purchaseId);
    assert.equal(pay.amountFen, 399);
    return callback(pay);
  }
  const remaining = async () =>
    (await api("/membership/me")).items.find((x) => x.channel === shop).remainingFreeNoodleUses;
  return { db, pool, restart, api, quote, order, prepare, callback, buy, remaining };
}

module.exports = { setup };
