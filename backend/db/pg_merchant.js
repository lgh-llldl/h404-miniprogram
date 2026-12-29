"use strict";
const { lockMerchantActor } = require("./pg_auth");
const { fail } = require("../mock/lib/quote");

function merchantService({ settle, db, id, insertOutbox, beginIdempotency, finishIdempotency, envelope }) {
  async function lockStore(tx, merchantId) {
    const store = await tx.one("SELECT * FROM merchants WHERE id=$1 FOR NO KEY UPDATE", [merchantId]);
    if (!store) fail("NOT_FOUND", "门店不存在", 404);
    return store;
  }
  async function full(tx, store) {
    return (
      store.capacity_limit !== null &&
      (
        await tx.one(
          `SELECT count(*)::int n FROM merchant_orders
      WHERE merchant_id=$1 AND kitchen_status IN ('accepted','preparing')`,
          [store.id],
        )
      ).n >= store.capacity_limit
    );
  }
  async function checkSubmission(tx, items) {
    for (const mid of [...new Set(items.map((i) => i.merchantId))].sort()) {
      if (await full(tx, await lockStore(tx, mid))) fail("MERCHANT_CLOSED", "制作容量已满", 400);
    }
  }
  async function blocked(tx, mo, store) {
    if (store.business_status !== "open") return "closed";
    if (store.business_hours) {
      const { local } = await tx.one("SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai','HH24:MI') AS local");
      if (local < store.business_hours[0] || local >= store.business_hours[1]) return "closed";
    }
    // Tracked quantities were already deducted at reservation, including the last unit.
    const items = await tx.many(
      `SELECT s.status,p.status product FROM order_items i JOIN skus s ON s.id=i.sku_id
      JOIN products p ON p.id=s.product_id WHERE i.merchant_order_id=$1 ORDER BY s.id FOR SHARE OF s,p`,
      [mo.id],
    );
    if (!items.length || items.some((i) => i.status !== "on_sale" || i.product !== "on_sale"))
      return "sold_out";
    if (await full(tx, store)) return "capacity";
  }
  async function record(tx, event, actor, from, to, reason) {
    const { aggregateId: target, aggregateType: type, eventType: action, requestId } = event;
    const eid = await insertOutbox(tx, event);
    await tx.query(
      `INSERT INTO status_history(id,entity_type,entity_id,from_status,to_status,operator_id,reason,event_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id("hist"), type, target, from, to, actor, reason, eid],
    );
    await tx.query(
      `INSERT INTO audit_logs(id,actor_id,action,business_id,summary,before_diff,after_diff,request_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        id("aud"),
        actor,
        action,
        target,
        reason,
        { status: from },
        { status: to, version: event.aggregateVersion },
        requestId,
      ],
    );
  }
  function eventFor(m, type, requestId) {
    return {
      eventType: type,
      aggregateType: "merchant_order",
      aggregateId: m.id,
      aggregateVersion: m.version,
      merchantId: m.merchant_id,
      requestId,
      data: {
        merchantOrderId: m.id,
        orderId: m.order_id,
        merchantId: m.merchant_id,
        channel: m.channel,
        kitchenStatus: m.kitchen_status,
        acceptMode: m.accept_mode_snapshot,
        ruleVersion: m.accept_rule_version,
        pickupCode: m.pickup_code,
      },
    };
  }
  async function escalate(tx, m, stage, due) {
    return tx.one(
      `INSERT INTO escalation_tasks(id,business_type,business_id,stage,due_at,status,unique_key)
      VALUES($1,'merchant_order',$2,$3,coalesce($4,now()),'pending',$5) ON CONFLICT(unique_key) DO NOTHING RETURNING id`,
      [id("esc"), m.id, stage, due, "merchant:" + m.id + ":" + stage],
    );
  }
  async function transition(tx, m, next, actor, requestId, reason, releaseStore) {
    const auto = Boolean(releaseStore);
    if (next === "accepted") {
      const cause = await blocked(tx, m, releaseStore || (await lockStore(tx, m.merchant_id)));
      if (cause) {
        if (!auto) fail("ORDER_STATE_CONFLICT", "暂停接单 " + cause);
        await escalate(tx, m, cause);
        const event = eventFor(m, "merchant.accept_paused", requestId);
        event.data.reason = cause;
        await record(tx, event, actor, "pending", "pending", cause);
        return;
      }
    }
    const row = await tx.one(
      `UPDATE merchant_orders SET kitchen_status=$2,version=version+1,updated_at=clock_timestamp(),
      accepted_at=CASE WHEN $2='accepted' THEN clock_timestamp() ELSE accepted_at END,
      accepted_by=CASE WHEN $2='accepted' THEN $3 ELSE accepted_by END,
      accept_method=CASE WHEN $2='accepted' THEN $4 ELSE accept_method END,
      reject_reason=$5,ready_at=CASE WHEN $2='ready' THEN clock_timestamp() ELSE ready_at END
      WHERE id=$1 RETURNING *`,
      [m.id, next, actor, auto ? "auto" : "manual", reason],
    );
    await tx.query(
      `UPDATE escalation_tasks SET status='cancelled',cancelled_at=now()
      WHERE business_type='merchant_order' AND business_id=$1 AND status='pending' AND stage IN ('closed','sold_out','capacity','timeout')`,
      [m.id],
    );
    if (next === "rejected") await escalate(tx, m, "rejected");
    const event = eventFor(row, "merchant." + next, requestId);
    if (next === "accepted") event.dedupeKey = `merchant.accepted:${m.id}:${row.version}:print`;
    if (next === "rejected") event.data.reason = "merchant_rejected";
    await record(tx, event, actor, m.kitchen_status, next, reason || (auto ? "auto" : "manual"));
    if (next === "accepted" && row.channel === "hot_food")
      await insertOutbox(tx, {
        ...event,
        eventType: "print.requested",
        dedupeKey: `print.requested:${m.id}:${row.version}:printer_mock`,
        data: { ...event.data, reprint: false, mock: true },
      });
    return { merchantOrderId: m.id, kitchenStatus: next };
  }
  // Parent is locked before any child change. Aggregate only after all stores are released.
  async function aggregate(tx, o, requestId) {
    const rows = await tx.many("SELECT id,kitchen_status FROM merchant_orders WHERE order_id=$1", [o.id]);
    const active = rows.filter((r) => !["rejected", "cancelled"].includes(r.kitchen_status));
    const rejected = rows.some((r) => r.kitchen_status === "rejected");
    const progressed = active.some((r) => r.kitchen_status !== "pending");
    if (!rejected && !progressed) return;
    const state = rejected ? (!active.length ? "exception" : progressed ? "preparing" : "paid")
      : active.every((r) => r.kitchen_status === "ready") ? "ready" : "preparing";
    await tx.query(
      "UPDATE orders SET fulfillment_status=$2,updated_at=clock_timestamp(),version=version+1 WHERE id=$1 AND fulfillment_status<>$2",
      [o.id, state],
    );
    if (active.length !== rows.length || active.some((r) => r.kitchen_status === "pending")) return;
    if (await tx.one("SELECT id FROM delivery_tasks WHERE order_id=$1", [o.id])) return;
    const tier = await tx.one(
      "SELECT reward_fen, order_count, pricing_revision FROM runner_trip_fee_tiers WHERE channel=$1 AND order_count=1 ORDER BY pricing_revision DESC LIMIT 1",
      [o.channel],
    );
    if (!tier) fail("CONFIG_ERROR", "缺少当前单笔配送费率", 500);
    const taskId = id("tsk");
    await tx.query(
      `INSERT INTO delivery_tasks(id,order_id,campus_id,channel,status,pricing_revision,quoted_reward_fen)
      VALUES($1,$2,$3,$4,'unassigned',$5,$6)`,
      [taskId, o.id, o.campus_id, o.channel, tier.pricing_revision, tier.reward_fen],
    );
    for (const m of active)
      await tx.query(
        `INSERT INTO delivery_items(id,task_id,order_id,merchant_order_id,pickup_status,dropoff_status)
      VALUES($1,$2,$3,$4,'pending','pending')`,
        [id("dli"), taskId, o.id, m.id],
      );
    await insertOutbox(tx, {
      eventType: "delivery.task_opened",
      aggregateType: "delivery_task",
      aggregateId: taskId,
      aggregateVersion: 1,
      requestId,
      data: {
        taskId,
        orderId: o.id,
        campusId: o.campus_id,
        channel: o.channel,
        merchantCount: active.length,
        quotedRewardFen: tier.reward_fen,
        tripOrderCount: tier.order_count,
      },
    });
  }
  async function merchantRequest(auth, action, target, input, key, hash, requestId, token) {
    const mid = auth.role === "admin" ? input.merchantId : auth.merchantId;
    const actor = auth.userId;
    return db.withTransaction(async (tx) => {
      const authorize = () => lockMerchantActor(tx, auth, token);
      if (action !== "settings") {
        if (!key) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
        const replay = await beginIdempotency(tx, actor, key, hash + ":" + auth.roleId + ":" + mid, false, authorize);
        if (replay) return replay;
      } else await authorize();
      let data;
      if (!target) {
        const store = await lockStore(tx, mid);
        data = {
          merchantId: mid,
          acceptMode: store.accept_mode,
          acceptModeVersion: store.accept_mode_version,
        };
        if (action === "settings") {
          data.businessStatus = store.business_status;
          data.pauseReason =
            store.business_status !== "open" ? "closed" : (await full(tx, store)) ? "capacity" : null;
        } else {
          if (auth.role === "admin" && (typeof input.reason !== "string" || !input.reason.trim() || input.reason.includes("\0")))
            fail("VALIDATION_ERROR", "管理员须填写原因", 400);
          if (auth.role === "admin") require("./pg_admin").checkVersion(input.expectedVersion, store.version);
          if (!["auto", "manual"].includes(input.acceptMode)) fail("VALIDATION_ERROR", "接单模式无效", 400);
          await tx.query(
            "UPDATE merchants SET accept_mode=$2,accept_mode_version=accept_mode_version+1,version=version+1,updated_at=clock_timestamp() WHERE id=$1",
            [mid, input.acceptMode],
          );
          data.acceptMode = input.acceptMode;
          data.acceptModeVersion++;
          await record(
            tx,
            {
              eventType: "merchant.accept_mode_changed",
              aggregateType: "merchant",
              aggregateId: mid,
              aggregateVersion: data.acceptModeVersion,
              merchantId: mid,
              requestId,
              data,
            },
            actor,
            store.accept_mode,
            data.acceptMode,
            auth.role === "admin" ? input.reason : "切换接单模式",
          );
        }
      } else {
        const ref = await tx.one("SELECT order_id,merchant_id FROM merchant_orders WHERE id=$1", [target]);
        if (!ref) fail("NOT_FOUND", "子单不存在", 404);
        if (ref.merchant_id !== mid) fail("FORBIDDEN", "仅限本店", 403);
        // Take the ledger FK lock before the parent, in refund lock order.
        if (action === "ready") await tx.one(
          "SELECT u.id FROM users u JOIN orders o ON o.customer_id=u.id WHERE o.id=$1 AND o.membership_id IS NOT NULL FOR KEY SHARE OF u",
          [ref.order_id],
        );
        const o = await tx.one("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [ref.order_id]);
        const m = await tx.one("SELECT * FROM merchant_orders WHERE id=$1 FOR UPDATE", [target]);
        const reason = action === "reject" && typeof input.reason === "string" ? input.reason.trim() : null;
        if (action === "reject" && !reason) fail("VALIDATION_ERROR", "拒单原因必填", 400);
        const legal = action === "ready" ? ["accepted", "preparing"] : ["pending"];
        if (
          !["paid", "partially_refunded"].includes(o.payment_status) ||
          !["paid", "preparing"].includes(o.fulfillment_status) ||
          !legal.includes(m.kitchen_status)
        )
          fail("ORDER_STATE_CONFLICT", "订单状态冲突");
        if (action === "ready") await settle(tx, o.id, "consume", requestId);
        data = await transition(
          tx,
          m,
          { accept: "accepted", ready: "ready", reject: "rejected" }[action],
          actor,
          requestId,
          reason,
        );
        await aggregate(tx, o, requestId);
      }
      const body = envelope("OK", "成功", data, requestId);
      if (action !== "settings") await finishIdempotency(tx, actor, key, 200, body);
      return { status: 200, body };
    });
  }
  async function sweepMerchantAcceptTimeouts(requestId = id("sweep")) {
    return db.withTransaction(async (tx) => {
      const rows = await tx.many(`SELECT m.*,m.created_at+c.seconds*interval '1 second' due FROM orders o
        JOIN merchant_orders m ON m.order_id=o.id
        JOIN quotes q ON q.id=o.quote_id
        CROSS JOIN LATERAL (
          SELECT (q.pricing_snapshot #>> '{pricing,configSnapshot,timeout_minutes}')::int * 60 AS seconds
          WHERE q.pricing_snapshot #>> '{pricing,configSnapshot,timeout_minutes}' IS NOT NULL
          UNION ALL (
          SELECT CASE WHEN value_type='int' THEN value_int END seconds FROM business_config
          WHERE q.pricing_snapshot #>> '{pricing,configSnapshot,timeout_minutes}' IS NULL AND config_key='merchant_accept_timeout_seconds' AND effective_at<=now() AND
          ((scope_type='merchant' AND scope_id=m.merchant_id) OR (scope_type='channel' AND scope_id=m.channel)
           OR (scope_type='global' AND scope_id=''))
          ORDER BY CASE scope_type WHEN 'merchant' THEN 1 WHEN 'channel' THEN 2 ELSE 3 END,revision DESC LIMIT 1)
        ) c WHERE o.payment_status IN ('paid','partially_refunded') AND o.fulfillment_status IN ('paid','preparing') AND m.kitchen_status='pending' AND c.seconds>=0
        AND m.created_at+c.seconds*interval '1 second'<=now() ORDER BY o.id,m.id FOR UPDATE OF o,m SKIP LOCKED`);
      let count = 0;
      for (const m of rows) {
        if (!(await escalate(tx, m, "timeout", m.due))) continue;
        await record(
          tx,
          eventFor(m, "merchant.timeout", requestId),
          "system",
          "pending",
          "pending",
          "timeout",
        );
        count++;
      }
      return count;
    });
  }
  return { lockStore, checkSubmission, transition, aggregate, merchantRequest, sweepMerchantAcceptTimeouts };
}
module.exports = { merchantService };
