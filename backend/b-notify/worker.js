"use strict";
// In-process capability. No listening socket, HTTP session or admin bearer.
// The host supplies a dedicated DAL and private single-writer journal.
const { simulationGate } = require("./adapters");
const { claimBatch } = require("./index");
const { openJournal } = require("./journal");
const { check, id } = require("./facts");
const fs = require("node:fs");
const path = require("node:path");

function createWorker({ db, directory, file, pageSize = 20 }) {
  simulationGate();
  check(Number.isInteger(pageSize) && pageSize > 0 && pageSize <= 50, "BAD_BATCH");
  const parent = path.dirname(file);
  const stat = fs.lstatSync(parent);
  check(path.resolve(parent) === fs.realpathSync(parent) && stat.isDirectory() &&
    stat.uid === process.getuid() && !(stat.mode & 0o077), "PRIVATE_DIRECTORY_REQUIRED");
  try {
    const f = fs.lstatSync(file);
    check(f.isFile() && f.nlink === 1 && f.uid === process.getuid() && !(f.mode & 0o077), "PRIVATE_FILE_REQUIRED");
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  const consumer = "worker:notify_test";
  const journal = openJournal({ file, consumer, directory, mockPrint: false });
  const consume = require("../db/pg_outbox")(db, () => ({ clause:"TRUE", params:[] }),
    row => ({
      eventId: row.event_id, eventType: row.event_type, schemaVersion: row.schema_version,
      occurredAt: new Date(row.created_at).toISOString(), aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id, aggregateVersion: row.aggregate_version,
      requestId: "req_" + row.event_id, dedupeKey: row.dedupe_key, ...(row.merchant_id ? {merchantId:row.merchant_id} : {}),
      data: row.payload
    }), async () => {
      simulationGate();
      return { role:"worker", actorId:"notify_test" };
    });
  async function api(route, body) {
    const action = /^\/events\/outbox\/(claim|ack|nack)$/.exec(route)?.[1];
    check(action, "FORBIDDEN");
    const result = await consume(null, action, body);
    if (!result) throw Object.assign(Error("LEASE_CONFLICT"), { status:409 });
    return result;
  }
  async function readOrder(orderId) {
    const view = await db.one(`SELECT o.id "orderId", o.order_no "orderNo", o.channel, o.payment_status "paymentStatus",
      o.fulfillment_status "fulfillmentStatus", d.id "deliveryTaskId", d.status "deliveryStatus",
      d.campus_id "taskCampusId" FROM orders o LEFT JOIN delivery_tasks d
      ON d.order_id=o.id AND d.status<>'cancelled' WHERE o.id=$1`, [id(orderId)]);
    check(view, "ORDER_MISMATCH");
    view.merchantOrders = await db.many(`SELECT id "merchantOrderId",merchant_id "merchantId",
      kitchen_status "kitchenStatus" FROM merchant_orders WHERE order_id=$1`, [orderId]);
    view.items = await db.many(`SELECT merchant_id "merchantId", product_name_snapshot name,
      quantity, noodle_service_qty "noodleServiceQty" FROM order_items WHERE order_id=$1`, [orderId]);
    return view;
  }
  let busy = false;
  return Object.freeze({ trace:journal.trace, async sync() {
    check(!busy,"SYNC_IN_PROGRESS");
    busy = true;
    try { return await claimBatch({api,pageSize,journal,readOrder}); }
    finally { busy = false; }
  }});
}
// One scheduler invocation per batch. The private lock covers both journals,
// including re-opening state after a previous process committed its source ack.
async function runBatch(options) {
  simulationGate();
  const {file,directory,retryPolicy,auditHandle}=options;
  const queueFile=file+".queue";
  const lock=file+".lock";
  const worker=createWorker(options);
  // Check audit authority before leasing. Never pass this local handle to HTTP.
  worker.trace(auditHandle);
  const fd=fs.openSync(lock,"wx",0o600);
  try {
    // Re-read after acquiring the lock in case another process ran in between.
    const source=createWorker(options);
    try {
      const f=fs.lstatSync(queueFile);
      check(f.isFile() && f.nlink===1 && f.uid===process.getuid() && !(f.mode & 0o077),"PRIVATE_FILE_REQUIRED");
    } catch (e) { if (e.code!=="ENOENT") throw e; }
    const delivery=require("./c04").createDelivery({file:queueFile,directory,retryPolicy});
    const leased=await source.sync();
    const queued=delivery.ingestFromConsumer(source,auditHandle);
    const drained=await delivery.drain();
    return {leased,queued,drained,unknown:delivery.recover()};
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
module.exports = { createWorker, runBatch };
