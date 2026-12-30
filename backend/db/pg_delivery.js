"use strict";

const { randomUUID, randomInt, createHash } = require("node:crypto");
const { fail } = require("../mock/lib/quote");
const { extractProofPhotoUrl } = require("../mock/lib/proof");
const conflict = () => fail("ORDER_STATE_CONFLICT", "当前状态不可操作");
const denied = () => fail("FORBIDDEN", "无权操作配送任务", 403);
const invalid = () => fail("VALIDATION_ERROR", "配送参数或订单号无效", 400);
const capacity = () => fail("DELIVERY_CAPACITY_EXCEEDED", "超出行程容量");
const mismatch = () => fail("DELIVERY_CHANNEL_MISMATCH", "不能混合业务");
const activeTripExists = () => fail("ACTIVE_TRIP_EXISTS", "当前已有未完成行程，请先完成当前行程后再接新单", 409);
const bump = "version=version+1,updated_at=clock_timestamp()";

// Count before joining stores. Only open trips follow the latest tier, as in price_trip().
async function listTrips(db, { runnerId, campusId }) {
  const rows = await db.many(
    `WITH trip_tasks AS (
       SELECT r.id AS trip_id,r.channel,r.campus_id,r.created_at,r.status AS trip_status,
              r.order_count,r.reward_fen,d.id AS task_id,d.order_id,d.status AS task_status,d.claimed_at
         FROM runner_trips r
         LEFT JOIN delivery_tasks d ON d.trip_id=r.id AND d.runner_id=r.runner_id
           AND d.campus_id=r.campus_id AND d.channel=r.channel AND d.status<>'cancelled'
        WHERE r.runner_id=$1 AND r.campus_id=$2 AND r.status IN ('open','locked','exception')
     ), open_counts AS (
       SELECT trip_id,count(DISTINCT order_id)::int AS n
         FROM trip_tasks WHERE trip_status='open' GROUP BY trip_id
     )
     SELECT t.trip_id,t.channel,t.trip_status,
            CASE WHEN t.trip_status='open' THEN c.n ELSE t.order_count END AS order_count,
            CASE WHEN t.trip_status='open' THEN (
              SELECT f.reward_fen FROM runner_trip_fee_tiers f
               WHERE f.channel=t.channel AND f.order_count=c.n
               ORDER BY f.pricing_revision DESC LIMIT 1
            ) ELSE t.reward_fen END AS reward_fen,
            t.task_id,t.order_id,o.order_no,o.business_date::text business_day,o.display_order_no,t.task_status,
            i.id AS item_id,i.pickup_status,mo.id AS merchant_order_id,
            m.id AS merchant_id,m.name AS merchant_name
       FROM trip_tasks t
       LEFT JOIN orders o ON o.id=t.order_id
       LEFT JOIN open_counts c ON c.trip_id=t.trip_id
       LEFT JOIN delivery_items i ON i.task_id=t.task_id AND i.order_id=t.order_id
       LEFT JOIN merchant_orders mo ON mo.id=i.merchant_order_id AND mo.order_id=t.order_id
       LEFT JOIN merchants m ON m.id=mo.merchant_id AND m.campus_id=t.campus_id
      ORDER BY t.created_at DESC,t.trip_id,t.claimed_at,t.task_id,i.id`,
    [runnerId, campusId],
  );
  const items = [];
  for (const row of rows) {
    if (items.at(-1)?.tripId !== row.trip_id) {
      if (row.reward_fen == null) conflict();
      items.push({
        tripId: row.trip_id, channel: row.channel, status: row.trip_status,
        orderCount: row.order_count, rewardFen: row.reward_fen, tasks: [],
      });
    }
    if (!row.task_id) continue;
    const tasks = items.at(-1).tasks;
    if (tasks.at(-1)?.taskId !== row.task_id) {
      tasks.push({
        taskId: row.task_id, orderId: row.order_id, orderNo: row.order_no, businessDate: row.business_day, displayOrderNo: row.display_order_no, status: row.task_status,
        pickedStores: [], pendingStores: [],
      });
    }
    if (!row.merchant_id || !["picked_up", "pending"].includes(row.pickup_status)) continue;
    const task = tasks.at(-1);
    const stores = row.pickup_status === "picked_up" ? task.pickedStores : task.pendingStores;
    stores.push({
      itemId: row.item_id, merchantOrderId: row.merchant_order_id,
      merchantId: row.merchant_id, merchantName: row.merchant_name, pickupStatus: row.pickup_status,
    });
  }
  return { items };
}

// Same lock order as refund: parent orders (stable order), trip, then tasks.
async function parents(tx, ids, a) {
  const rows = await tx.many(
    `SELECT o.id,o.order_no,o.customer_id,o.campus_id,o.channel,o.payment_status,o.fulfillment_status,o.delivery_code_hash,d.trip_id FROM orders o JOIN delivery_tasks d
    ON o.id=d.order_id AND o.channel=d.channel AND o.campus_id=d.campus_id
    WHERE d.id=ANY($1) ORDER BY o.id FOR UPDATE OF o`,
    [ids],
  );
  if (rows.length !== ids.length) fail("NOT_FOUND", "任务不存在", 404);
  for (const o of rows) {
    if (o.campus_id !== a.campusId) denied();
    if (
      !["paid", "partially_refunded"].includes(o.payment_status) ||
      !["paid", "preparing", "ready", "delivering"].includes(
        o.fulfillment_status,
      )
    )
      conflict();
  }
  return rows;
}

async function invalidAttempts(tx, id) {
  const { n } = await tx.one(
    `SELECT count(*)::int n FROM audit_logs a WHERE a.business_id=$1
      AND a.action='delivery.invalid_code' AND a.created_at > coalesce((
        SELECT max(r.created_at) FROM audit_logs r WHERE r.business_id=$1
        AND r.action='delivery.resume' AND r.after_diff->>'codeReset'='true'),'-infinity'::timestamptz)`,
    [id],
  );
  return n;
}


async function runnerMultiTripMode(tx) {
  const row = await tx.one(
    `SELECT value_text FROM business_config
      WHERE config_key='runner_multi_trip_mode' AND scope_type='global' AND scope_id=''
        AND value_type='text' AND effective_at<=statement_timestamp()
      ORDER BY revision DESC LIMIT 1`,
  );
  return row?.value_text === "allow_multi_trip" ? "allow_multi_trip" : "single_active_trip";
}

async function claim(tx, a, ids, tripId, forceNewTrip = false) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.some((x) => typeof x !== "string" || !x) ||
    new Set(ids).size !== ids.length ||
    (tripId != null && (typeof tripId !== "string" || !tripId))
  )
    invalid();
  // Serialize concurrent claims by the same runner so cross-trip unfinished order cap cannot race.
  await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    "runner_claim:" + a.runnerId,
  ]);
  const { order_cap: cap } = await tx.one(
    "SELECT order_cap FROM runners WHERE id=$1",
    [a.runnerId],
  );
  if (ids.length > cap) capacity();
  const orders = await parents(tx, ids, a);
  const { n: held } = await tx.one(
    `SELECT count(DISTINCT order_id)::int n
       FROM delivery_tasks
      WHERE runner_id=$1 AND status IN ('assigned','picked_up','delivering','exception')`,
    [a.runnerId],
  );
  const distinctNewOrders = new Set(orders.map((o) => o.id)).size;
  if (held + distinctNewOrders > cap) capacity();
  const channel = orders[0].channel;
  if (orders.some((o) => o.channel !== channel)) mismatch();
  // D04 (owner-confirmed 2026-12-27): under single_active_trip, a runner may hold at most ONE
  // unfinished trip across all channels ('open'/'locked'/'exception'). While open, same-channel
  // claims auto-attach up to 5 parent orders; once locked (or in another channel), both appending
  // and opening a new trip are rejected with 409 until the unfinished trip completes.
  if (tripId === "") invalid();
  const mode = await runnerMultiTripMode(tx);
  if (mode === "single_active_trip") {
    const activeTrips = await tx.many(
      `SELECT id, campus_id, channel, status FROM runner_trips
         WHERE runner_id=$1 AND status IN ('open','locked','exception')
         ORDER BY id ASC FOR UPDATE`,
      [a.runnerId],
    );
    if (tripId) {
      const target = await tx.one(
        "SELECT * FROM runner_trips WHERE id=$1 FOR UPDATE",
        [tripId],
      );
      if (!target || target.runner_id !== a.runnerId || target.campus_id !== a.campusId)
        denied();
      if (target.status !== "open") conflict();
      if (target.channel !== channel) mismatch();
      if (forceNewTrip || activeTrips.some((t) => t.id !== target.id))
        activeTripExists();
    } else if (activeTrips.length > 0) {
      if (forceNewTrip || activeTrips.length > 1) activeTripExists();
      const active = activeTrips[0];
      if (
        active.campus_id !== a.campusId ||
        active.status !== "open" ||
        active.channel !== channel
      ) {
        activeTripExists();
      }
      tripId = active.id;
    }
  }
  let orderCount = new Set(orders.map((o) => o.id)).size;
  if (tripId) {
    const trip = await tx.one(
      "SELECT * FROM runner_trips WHERE id=$1 FOR UPDATE",
      [tripId],
    );
    if (!trip || trip.runner_id !== a.runnerId || trip.campus_id !== a.campusId)
      denied();
    if (trip.status !== "open") conflict();
    if (trip.channel !== channel) mismatch();
    const { n } = await tx.one(
      "SELECT count(DISTINCT order_id)::int n FROM delivery_tasks WHERE trip_id=$1 AND status<>'cancelled'",
      [tripId],
    );
    orderCount += n;
    if (orderCount > cap) capacity();
  }
  const tier = await tx.one(
    "SELECT * FROM runner_trip_fee_tiers WHERE channel=$1 AND order_count=$2 ORDER BY pricing_revision DESC LIMIT 1",
    [channel, orderCount],
  );
  if (!tier) conflict();
  const terms = [
    tripId || randomUUID(),
    orderCount,
    tier.reward_fen,
    tier.pricing_revision,
  ];
  if (tripId)
    await tx.query(
      `UPDATE runner_trips SET order_count=$2,reward_fen=$3,pricing_revision=$4,${bump} WHERE id=$1`,
      terms,
    );
  else
    await tx.query(
      `INSERT INTO runner_trips(id,order_count,reward_fen,pricing_revision,runner_id,campus_id,channel,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,'open')`,
      [...terms, a.runnerId, a.campusId, channel],
    );
  // One statement lets the A09 trigger see the entire batch.
  const result = await tx.query(
    `UPDATE delivery_tasks SET trip_id=$1,runner_id=$2,status='assigned',
    claimed_at=clock_timestamp(),${bump} WHERE id=ANY($3) AND status='unassigned'`,
    [terms[0], a.runnerId, ids],
  );
  if (result.rowCount !== ids.length)
    fail("DELIVERY_ALREADY_CLAIMED", "任务已被领取");
  return {
    tripId: terms[0],
    channel,
    orderCount,
    rewardFen: tier.reward_fen,
    taskIds: ids,
  };
}

async function advance(tx, a, taskId, action, itemId, b, requestId) {
  // Updating fulfillment can book ledger entries and acquire a customer FK
  // lock. Refund locks that customer before the order, so take it first.
  await tx.query(
    `SELECT u.id FROM users u JOIN orders o ON o.customer_id=u.id
      JOIN delivery_tasks d ON d.order_id=o.id
      WHERE d.id=$1 AND d.runner_id=$2 FOR KEY SHARE OF u`,
    [taskId, a.runnerId],
  );
  const [o] = await parents(tx, [taskId], a);
  const trip = await tx.one(
    "SELECT * FROM runner_trips WHERE id=$1 FOR UPDATE",
    [o.trip_id],
  );
  const task = await tx.one(
    "SELECT * FROM delivery_tasks WHERE id=$1 FOR UPDATE",
    [taskId],
  );
  if (
    !trip ||
    trip.runner_id !== a.runnerId ||
    task.runner_id !== a.runnerId ||
    task.trip_id !== trip.id
  )
    denied();
  if (
    !["assigned", "picked_up", "delivering"].includes(task.status) ||
    !["open", "locked", "exception"].includes(trip.status)
  )
    conflict();
  const audit = (kind, reason) =>
    tx.query(
      `INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id)
    VALUES(gen_random_uuid(),$1,$2,$3,$4,$5)`,
      [a.runnerId, kind, o.id, reason, requestId],
    );
  async function setTask(status, time = "") {
    await tx.query(
      `UPDATE delivery_tasks SET status=$2,${time}${bump} WHERE id=$1`,
      [taskId, status],
    );
    task.status = status;
  }
  async function setOrder(status) {
    await tx.query(
      `UPDATE orders SET fulfillment_status=$2,${bump} WHERE id=$1`,
      [o.id, status],
    );
  }
  if (trip.status === "open") {
    const { order_cap } = await tx.one(
      "SELECT order_cap FROM runners WHERE id=$1",
      [a.runnerId],
    );
    const { n } = await tx.one(
      "SELECT count(*)::int n FROM delivery_tasks WHERE trip_id=$1 AND status<>'cancelled'",
      [trip.id],
    );
    if (n > order_cap) capacity();
    const locked = await tx.one(
      `UPDATE runner_trips SET status='locked',${bump} WHERE id=$1 RETURNING status`,
      [trip.id],
    );
    if (locked.status !== "locked") conflict();
  }
  if (action === "exception") {
    if (
      typeof b.reason !== "string" ||
      !b.reason.trim() ||
      b.reason.length > 300
    )
      invalid();
    await audit("delivery.exception", b.reason.trim());
    await tx.query(
      `UPDATE runner_trips SET status='exception',${bump} WHERE id=$1 AND status='locked'`,
      [trip.id],
    );
    await setTask("exception");
    return { taskId, status: task.status };
  }
  if (action === "pickup") {
    if (task.status !== "assigned") conflict();
    if (
      typeof b.orderNo !== "string" ||
      !b.orderNo.trim() ||
      typeof b.merchantOrderId !== "string"
    )
      invalid();
    if (b.orderNo.trim() !== o.order_no) invalid();
    const item = await tx.one(
      `SELECT i.id,i.pickup_status,m.kitchen_status FROM delivery_items i
      JOIN merchant_orders m ON m.id=i.merchant_order_id
      WHERE i.task_id=$1 AND m.id=$2 AND ($3::text IS NULL OR i.id=$3)`,
      [taskId, b.merchantOrderId, itemId || null],
    );
    if (!item) invalid();
    if (item.kitchen_status !== "ready" || item.pickup_status !== "pending")
      conflict();
    await tx.query(
      `UPDATE delivery_items SET pickup_status='picked_up',picked_up_at=now(),${bump} WHERE id=$1`,
      [item.id],
    );
    if (
      !(await tx.one(
        "SELECT 1 FROM delivery_items WHERE task_id=$1 AND pickup_status<>'picked_up' LIMIT 1",
        [taskId],
      ))
    )
      await setTask("picked_up", "picked_up_at=now(),");
    return { taskId, status: task.status };
  }
  if (task.status === "picked_up" && o.fulfillment_status === "ready") {
    await setTask("delivering");
    await setOrder("delivering");
    if (action === "depart") return { taskId, status: task.status };
  } else if (
    action === "depart" ||
    task.status !== "delivering" ||
    o.fulfillment_status !== "delivering"
  )
    conflict();

  const items = await tx.many("SELECT * FROM delivery_items WHERE task_id=$1", [
    taskId,
  ]);
  // The legacy item URL validates membership only. Both routes deliver the whole task.
  if (itemId && !items.some((i) => i.id === itemId)) fail("NOT_FOUND", "明细不存在", 404);
  if (
    !items.length ||
    items.some(
      (i) => i.pickup_status !== "picked_up" || i.dropoff_status !== "pending",
    )
  )
    conflict();
  const proof = extractProofPhotoUrl(b);
  if (!proof) {
    await audit("delivery.missing_proof", "缺少有效送达凭证照片");
    return {
      error: {
        code: "DELIVERY_PROOF_REQUIRED",
        message: "请上传送达凭证照片（食物+寝室门牌号）",
        status: 400,
      },
    };
  }
  if (proof.photoId) {
    const uploaded = await tx.one(
      "SELECT content_type, data_base64 FROM delivery_proofs WHERE id=$1 AND order_id=$2 AND task_id=$3 AND runner_id=$4 FOR SHARE",
      [proof.photoId, o.id, taskId, a.runnerId],
    );
    if (!uploaded || (await require("../mock/lib/proof").validateProofUpload({ contentType: uploaded.content_type, dataBase64: uploaded.data_base64 })).error) {
      await audit("delivery.missing_proof", "送达凭证照片未找到");
      return {
        error: {
          code: "DELIVERY_PROOF_REQUIRED",
          message: "送达凭证照片不存在，请重新上传",
          status: 400,
        },
      };
    }
  }
  // One customer handoff covers every pickup point.
  await tx.query(
    `UPDATE delivery_items
        SET dropoff_status='delivered',delivered_at=now(),
            delivery_proof_url=$2,delivery_proof_uploaded_at=clock_timestamp(),${bump}
      WHERE task_id=$1`,
    [taskId, proof.url],
  );
  await setTask("delivered", "delivered_at=now(),");
  await tx.query(
    `UPDATE orders
        SET fulfillment_status='delivered',
            delivery_proof_url=$2,delivery_proof_uploaded_at=clock_timestamp(),${bump}
      WHERE id=$1`,
    [o.id, proof.url],
  );
  await tx.query(
    `UPDATE merchant_orders
        SET kitchen_status='completed',completed_at=clock_timestamp(),${bump}
      WHERE order_id=$1 AND kitchen_status NOT IN ('cancelled','rejected','completed')`,
    [o.id],
  );
  await audit("merchant.auto_completed", "跑腿送达完成，商家订单自动完成");
  const messageId = "msg_" + randomUUID().replace(/-/g, "").slice(0, 16);
  await tx.query(
    `INSERT INTO customer_messages (id,customer_id,order_id,order_no,type,title,content,photo_url,created_at,read_at)
     VALUES ($1,$2,$3,$4,'order_delivered','跑腿配送通知',$5,$6,clock_timestamp(),NULL)`,
    [messageId, o.customer_id, o.id, o.order_no, "订单已送达（订单号 " + o.order_no + "）", proof.url],
  );
  await tx.query(
    `UPDATE runner_trips SET status='completed',${bump} WHERE id=$1 AND status='locked'
    AND NOT EXISTS(SELECT FROM delivery_tasks WHERE trip_id=$1 AND status NOT IN ('delivered','cancelled'))`,
    [trip.id],
  );
  return {
    taskId,
    status: task.status,
    deliveryProofUrl: proof.url,
    merchantOrdersCompleted: true,
    messageId,
  };
}

async function rotate(tx,a,id,requestId) {
  const o = await tx.one("SELECT * FROM orders WHERE id=$1 AND customer_id=$2 FOR UPDATE",[id,a.userId]);
  if(!o) denied();
  if(!["unpaid","paid","partially_refunded"].includes(o.payment_status) ||
     !["pending_payment","paid","preparing","ready","delivering"].includes(o.fulfillment_status)) conflict();
  if(await invalidAttempts(tx,id)>=5)
    fail("DELIVERY_CODE_LOCKED","送达码尝试次数耗尽",409);
  let deliveryCode,hash;
  do {
    deliveryCode=String(randomInt(1000,10000));
    hash=createHash("sha256").update(deliveryCode+":"+id).digest("hex");
  } while(hash===o.delivery_code_hash);
  await tx.query(`UPDATE orders SET delivery_code_hash=$2,${bump} WHERE id=$1`,[id,hash]);
  await tx.query(`INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id)
    VALUES(gen_random_uuid(),$1,'delivery.rotate',$2,'顾客重新生成送达码',$3)`,[a.userId,id,requestId]);
  return {orderId:id,rotated:true,deliveryCode};
}

async function resume(tx,a,id,reason,requestId) {
  if(typeof reason!=="string" || !reason.trim() || reason.length>300) invalid();
  const [o]=await parents(tx,[id],a);
  const trip=await tx.one("SELECT * FROM runner_trips WHERE id=$1 FOR UPDATE",[o.trip_id]);
  const task=await tx.one("SELECT * FROM delivery_tasks WHERE id=$1 FOR UPDATE",[id]);
  if(trip?.status!=="exception" || task.status!=="exception" || trip.locked_tasks?.[id]!==o.id) conflict();
  const codeReset=(await invalidAttempts(tx,o.id))>=5;
  const status=o.fulfillment_status==="delivering"?"delivering":task.picked_up_at?"picked_up":"assigned";
  await tx.query(`UPDATE delivery_tasks SET status=$2,${bump} WHERE id=$1`,[id,status]);
  await tx.query(`INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id,after_diff)
    VALUES(gen_random_uuid(),$1,'delivery.resume',$2,$3,$4,$5)`,[a.userId,o.id,reason.trim(),requestId,{taskId:id,tripId:trip.id,status,codeReset}]);
  // A07 rechecks the original frozen task set. Refund differences stay in review.
  await tx.query("SELECT set_config('h404.resume_trip',$1,true)",[trip.id]);
  await tx.query(`UPDATE runner_trips SET status='locked',${bump} WHERE id=$1
    AND NOT EXISTS(SELECT FROM delivery_tasks WHERE trip_id=$1 AND status='exception')`,[trip.id]);
  const tripStatus=(await tx.one("SELECT status FROM runner_trips WHERE id=$1",[trip.id])).status;
  return {taskId:id,status,codeReset,tripStatus};
}

async function deliveryRequest(path, b, a, requestId, write) {
  if (!a) fail("UNAUTHORIZED", "未登录", 401);
  if(path.startsWith("/orders/")) {
    if(a.role!=="customer") denied();
    return write(tx=>rotate(tx,a,path.split("/")[2],requestId));
  }
  if(path.startsWith("/admin/")) {
    if(a.role!=="admin") denied();
    return write(tx=>resume(tx,a,path.split("/")[3],b.reason,requestId));
  }
  if (a.role !== "runner") denied();
  const match = path.match(
    /^\/(?:deliveries|delivery-tasks)\/([^/]+)\/(claim|pickup|depart|exception|complete|items\/([^/]+)\/(complete|pickup))$/,
  );
  if (path === "/deliveries/trips")
    return write((tx) => claim(tx, a, b.taskIds, b.tripId, b.forceNewTrip === true));
  if (!match) fail("NOT_FOUND", "接口不存在", 404);
  const [, id, rawAction, item, itemAction] = match;
  const action = itemAction || rawAction;
  if (action === "claim") return write((tx) => claim(tx, a, [id], b.tripId, b.forceNewTrip === true));
  const result = await write((tx) =>
    advance(tx, a, id, action, item, b, requestId),
  );
  // Return the error after committing the attempt and its replay key.
  if (result.error) {
    const { code, message, status } = result.error;
    fail(code, message, status);
  }
  return result;
}

module.exports = { deliveryRequest, listTrips };
