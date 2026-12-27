"use strict";
const { fail } = require("../mock/lib/quote");
const { lockMerchantActor } = require("./pg_auth");
const { enforceAdminSeparation, recordDeniedAudit } = require("./admin_rbac");

function validate(ok) {
  if (!ok) fail("VALIDATION_ERROR", "财务参数无效", 400);
}
const fen = (n) => Number.isInteger(n) && n >= 0 && n <= 2147483647;
const date = (s) =>
  typeof s === "string" &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  s >= "0001" &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().startsWith(s);
const pending = `SELECT m.id,m.merchant_id,m.channel,i.sku_id FROM merchant_orders m
 JOIN orders o ON o.id=m.order_id JOIN order_items i ON i.merchant_order_id=m.id
 WHERE o.payment_status IN ('paid','partially_refunded') AND o.fulfillment_status NOT IN ('cancelled','exception')
 AND m.kitchen_status NOT IN ('cancelled','rejected')
 AND NOT EXISTS(SELECT FROM settlement_entries WHERE business_ref_type='merchant_order' AND business_ref_id=m.id
   AND entry_type='goods_payable' AND counterparty_type='merchant' AND counterparty_id=m.merchant_id)`;

function entryAmounts(rows) {
  return rows.map(row => {
    const n = Number(row.amount_fen);
    return Number.isSafeInteger(n) ? { ...row, amount_fen: n } : row;
  });
}

async function read(tx, auth, action, q) {
  if (auth.role !== "admin") {
    const owner = auth.role === "merchant" ? auth.merchantId : auth.runnerId;
    if (!owner || q.getAll(auth.role + "Id").some((id) => id !== owner)) fail("FORBIDDEN", "无权限", 403);
    const args = [auth.role, owner];
    return {
      items: entryAmounts(await tx.many(
        `SELECT channel,entry_type,amount_fen,business_ref_id,available,created_at,sheet_id
        FROM finance_available LEFT JOIN active_lines ON entry_id=id
        WHERE counterparty_type=$1 AND counterparty_id=$2`,
        args,
      )),
      sheets: await tx.many("SELECT * FROM finance_sheets WHERE owner_type=$1 AND owner_id=$2", args),
    };
  }
  if (action === "daily") {
    const day = q.get("date");
    validate(date(day));
    return {
      counterparties: await tx.many(
        `SELECT channel,counterparty_type,counterparty_id,sum(amount_fen) amount_fen
         FROM report_entries WHERE counterparty_type IN ('merchant','runner')
         AND entry_type IN ('goods_payable','runner_payable','reversal','compensation')
         AND created_at >= $1::date::timestamp AT TIME ZONE 'Asia/Shanghai'
         AND created_at < ($1::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai' GROUP BY 1,2,3`,
        [day],
      ),
      items: await tx.many(
        `SELECT channel,
      CASE WHEN entry_type='reversal' THEN 'goods_payable' ELSE entry_type END category,
      sum(amount_fen) amount_fen,
      sum(amount_fen) FILTER(WHERE entry_type='refund' AND snapshot->>'source'='goods') goods_refund_fen,
      sum(amount_fen) FILTER(WHERE entry_type='refund' AND snapshot->>'source'='membership') membership_refund_fen,
      sum(amount_fen) FILTER(WHERE entry_type='refund' AND snapshot->>'source'='exception') exception_refund_fen FROM report_entries
      WHERE created_at >= $1::date::timestamp AT TIME ZONE 'Asia/Shanghai'
      AND created_at < ($1::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai' GROUP BY 1,2`,
        [day],
      ),
    };
  }
  if (action === "sheets") return { items: await tx.many("SELECT * FROM finance_sheets") };
  return {
    items: entryAmounts(await tx.many(
      "SELECT e.*,sheet_id,coalesce(h.xmin::text::bigint::float8,0) AS hold_version FROM finance_available e LEFT JOIN active_lines l ON l.entry_id=e.id LEFT JOIN finance_holds h ON h.entry_id=e.id",
    )),
    missingPayables: await tx.many(pending),
    unconfigured: await tx.many(pending + " AND NOT EXISTS(SELECT FROM agreed_prices WHERE sku_id=i.sku_id)"),
    exceptions: await tx.many("SELECT id,channel,runner_id,campus_id,locked_at,reward_fen,pricing_revision,order_count,locked_tasks FROM runner_trips WHERE status='exception'"),
    prices: await tx.many("SELECT * FROM agreed_prices"),
    rates: await tx.many("SELECT * FROM runner_trip_fee_tiers"),
  };
}

async function modify(tx, actor, action, b, requestId) {
  validate(typeof b.reason === "string" && b.reason.trim());
  function checkRevision(current) {
    validate(fen(b.expectedRevision) && (action === "price" || b.expectedRevision > 0));
    if (b.expectedRevision !== current) fail("VERSION_CONFLICT", "修订号已更新，请刷新", 409);
  }
  // Serialize administrative revisions and sheet membership across server processes.
  await tx.query("SELECT pg_advisory_xact_lock(404,707)");
  async function audit(id, before, after, deltaFen) {
    await tx.query(
      `INSERT INTO audit_logs(id,actor_id,action,business_id,summary,before_diff,after_diff,request_id)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7)`,
      [actor, "finance." + action, id, b.reason, before || {}, { value: after, deltaFen }, requestId],
    );
  }
  if (action === "resolve") {
    validate(typeof b.tripId === "string" && fen(b.approvedFen));
    const trip = await tx.one("SELECT * FROM runner_trips WHERE id=$1 FOR UPDATE", [b.tripId]);
    if (!trip || trip.status !== "exception" || !trip.locked_tasks)
      fail("ORDER_STATE_CONFLICT", "需要待处理的锁定异常行程");
    if (await tx.one("SELECT id FROM delivery_tasks WHERE trip_id=$1 AND status NOT IN ('delivered','cancelled') LIMIT 1", [trip.id]))
      fail("ORDER_STATE_CONFLICT", "行程内任务须先送达或取消", 409);
    const decision = { tripId: trip.id, originalFen: trip.reward_fen, approvedFen: b.approvedFen };
    const posted = await tx.one(
      `INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,entry_type,amount_fen,
        counterparty_type,counterparty_id,settlement_key,status,snapshot)
       VALUES(gen_random_uuid(),'trip',$1,$2,'runner_payable',$3,'runner',$4,'trip:runner_payable:'||$1,'recorded',$5)
       ON CONFLICT DO NOTHING RETURNING id`,
      [trip.id, trip.channel, b.approvedFen, trip.runner_id, { ...decision, reason: b.reason }],
    );
    if (!posted) fail("ORDER_STATE_CONFLICT", "行程已入账");
    await tx.query("UPDATE runner_trips SET status='resolved',version=version+1,updated_at=now() WHERE id=$1", [trip.id]);
    await audit(trip.id, trip, decision, b.approvedFen);
    return decision;
  }
  if (action === "hold" || action === "adjust") {
    validate(typeof b.entryId === "string");
    const entry = await tx.one(
      `SELECT e.*,s.status sheet_status FROM finance_available e
      LEFT JOIN active_lines l ON l.entry_id=e.id LEFT JOIN finance_sheets s ON s.id=l.sheet_id
      WHERE e.id=$1 AND (e.entry_type IN ('runner_payable','goods_payable','compensation') OR ($2 AND e.entry_type='reversal'))`,
      [b.entryId, action === "hold"],
    );
    validate(entry);
    if (action === "hold") {
      validate(typeof b.frozen === "boolean" && entry.sheet_status !== "settled_mock");
      if (!b.frozen && entry.entry_type !== "compensation" &&
          !await tx.one("SELECT id FROM verified_postings WHERE id=$1", [entry.id]))
        fail("ORDER_STATE_CONFLICT", "重复或异常应付不能通过普通解冻解除", 409);
      const prior = await tx.one("SELECT *,xmin::text::bigint::float8 AS version FROM finance_holds WHERE entry_id=$1 FOR UPDATE", [entry.id]);
      validate(Number.isSafeInteger(b.expectedVersion) && b.expectedVersion >= 0);
      if (b.expectedVersion !== (prior?.version ?? 0)) fail("VERSION_CONFLICT", "冻结状态已更新，请刷新");
      const row = await tx.one(
        `INSERT INTO finance_holds VALUES($1,$2)
        ON CONFLICT(entry_id) DO UPDATE SET frozen=excluded.frozen RETURNING *`,
        [entry.id, b.frozen],
      );
      await audit(entry.id, prior, row, 0);
      return row;
    }
    validate(
      entry.sheet_status === "settled_mock" &&
        Number.isInteger(b.deltaFen) &&
        b.deltaFen !== 0 &&
        fen(Math.abs(b.deltaFen)),
    );
    const ref = require("node:crypto").randomUUID();
    await tx.query("SELECT book('compensation','adjustment',$1,$2,$3,$4,$5,$6)", [
      ref,
      entry.channel,
      b.deltaFen,
      entry.counterparty_type,
      entry.counterparty_id,
      { entryId: entry.id },
    ]);
    await audit(entry.id, entry, { ref }, b.deltaFen);
    return { ref };
  }
  if (action === "price") {
    await tx.query("SELECT pg_advisory_xact_lock(404,708)");
    validate(
      fen(b.priceFen) &&
        typeof b.skuId === "string" &&
        (await tx.one("SELECT id FROM skus WHERE id=$1", [b.skuId])),
    );
    const prev = await tx.one("SELECT * FROM agreed_prices WHERE sku_id=$1 ORDER BY revision DESC LIMIT 1", [
      b.skuId,
    ]);
    checkRevision(prev?.revision ?? 0);
    const missing = await tx.many("SELECT DISTINCT id FROM (" + pending + ") p WHERE sku_id=$1 ORDER BY id", [
      b.skuId,
    ]);
    const row = await tx.one(
      "INSERT INTO agreed_prices(sku_id,revision,price_fen,changed_by) VALUES($1,$2,$3,$4) RETURNING *",
      [b.skuId, (prev?.revision || 0) + 1, b.priceFen, actor],
    );
    await audit(b.skuId, prev, row, b.priceFen - (prev?.price_fen || 0));
    for (const { id } of missing) {
      await tx.query(
        "SELECT id FROM orders WHERE id=(SELECT order_id FROM merchant_orders WHERE id=$1) FOR UPDATE",
        [id],
      );
      await tx.query("SELECT price_store($1)", [id]);
      const posted = await tx.one(
        "SELECT * FROM settlement_entries WHERE business_ref_type='merchant_order' AND business_ref_id=$1 AND entry_type='goods_payable' AND counterparty_type='merchant' AND counterparty_id=(SELECT merchant_id FROM merchant_orders WHERE id=$1)",
        [id],
      );
      if (posted) await audit(id, null, posted, posted.amount_fen);
    }
    return row;
  }
  if (action === "rates") {
    validate(Object.keys(b).every(k=>["channel","rates","reason","expectedRevision"].includes(k)));
    validate(
      ["hot_food", "convenience"].includes(b.channel) &&
        Array.isArray(b.rates) &&
        b.rates.length === 5 &&
        b.rates.every((n) => fen(n) && n > 0),
    );
    const prev = await tx.many(
      "SELECT * FROM runner_trip_fee_tiers WHERE channel=$1 ORDER BY pricing_revision DESC,order_count LIMIT 5",
      [b.channel],
    );
    checkRevision(prev[0].pricing_revision);
    const revision = prev[0].pricing_revision + 1;
    for (const [i, n] of b.rates.entries()) {
      const row = await tx.one("INSERT INTO runner_trip_fee_tiers VALUES($1,$2,$3,$4) RETURNING *", [
        b.channel,
        revision,
        i + 1,
        n,
      ]);
      await audit(b.channel, prev[i], row, n - prev[i].reward_fen);
    }
    return { revision };
  }
  if (action === "generate") {
    validate(date(b.week) && new Date(b.week).getUTCDay() === 1);
    const candidates = await tx.many(
      `SELECT counterparty_type, counterparty_id,array_agg(id) ids,sum(amount_fen) total
      FROM finance_available e WHERE available AND counterparty_type IN ('merchant','runner')
      AND created_at < ($1::date+7)::timestamp AT TIME ZONE 'Asia/Shanghai'
      AND NOT EXISTS(SELECT FROM active_lines WHERE entry_id=e.id)
      -- Defer both unassigned legs until the later posting falls inside the cutoff.
      AND NOT EXISTS (
        SELECT FROM settlement_entries p WHERE e.business_ref_type='merchant_order'
        AND p.business_ref_type=e.business_ref_type AND p.business_ref_id=e.business_ref_id
        AND p.entry_type IN ('goods_payable','reversal') AND p.status='recorded'
        AND p.created_at >= ($1::date+7)::timestamp AT TIME ZONE 'Asia/Shanghai'
        AND NOT EXISTS(SELECT FROM active_lines WHERE entry_id=p.id))
      GROUP BY 1,2`,
      [b.week],
    );
    for (const c of candidates) {
      const sheet = await tx.one(
        `INSERT INTO finance_sheets(week_start,owner_type,owner_id,total_fen)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *`,
        [b.week, c.counterparty_type, c.counterparty_id, c.total],
      );
      if (!sheet) continue;
      await tx.query("INSERT INTO finance_lines SELECT unnest($1::text[]),$2", [c.ids, sheet.id]);
      await audit(sheet.id, null, sheet, c.total);
    }
    return { items: await tx.many("SELECT * FROM finance_sheets WHERE week_start=$1 AND status<>'voided' ORDER BY id", [b.week]) };
  }
  validate(typeof b.sheetId === "string" && ["approved", "rejected", "settled_mock", "voided"].includes(b.status));
  const old = await tx.one("SELECT * FROM finance_sheets WHERE id=$1 FOR UPDATE", [b.sheetId]);
  if (!old) fail("NOT_FOUND", "结算单不存在", 404);
  const valid = b.status === "voided" ? ["pending","approved","rejected"].includes(old.status) :
    b.status === "settled_mock"
      ? old.status === "approved"
      : old.status === "pending" || (old.status === "rejected" && b.status === "approved");
  if (!valid) fail("ORDER_STATE_CONFLICT", "审核状态冲突");
  if (["approved","settled_mock"].includes(b.status)) {
    await tx.query(
      `SELECT o.id FROM orders o JOIN merchant_orders m ON m.order_id=o.id
      JOIN settlement_entries e ON e.business_ref_id=m.id JOIN active_lines l ON l.entry_id=e.id
      WHERE l.sheet_id=$1 ORDER BY o.id FOR UPDATE OF o,m`,
      [old.id],
    );
    if (
      await tx.one(
        `SELECT 1 FROM finance_available e JOIN active_lines l ON l.entry_id=e.id
      JOIN finance_sheets s ON s.id=l.sheet_id
      WHERE l.sheet_id=$1 AND (available IS NOT TRUE OR
        (e.counterparty_type,e.counterparty_id) IS DISTINCT FROM (s.owner_type,s.owner_id)) LIMIT 1`,
        [old.id],
      )
    )
      fail("ORDER_STATE_CONFLICT", "含冻结或已冲销应付款");
  }
  const row = await tx.one("UPDATE finance_sheets SET status=$2 WHERE id=$1 RETURNING *", [old.id, b.status]);
  await audit(row.id, old, row, 0);
  return row;
}

module.exports =
  ({ db, beginIdempotency, finishIdempotency, envelope, handler }) =>
  async (auth, token, action, q, b, key, hash, requestId, post) => {
    try {
      return await db.withTransaction(async (tx) => {
      const authorize = async () => {
        await lockMerchantActor(tx, auth, token);
        if (auth.role === "admin") {
          const actionKey = handler
            ? (post ? "management:" + action : "management:read")
            : (post ? "finance:" + action : "finance:read");
          enforceAdminSeparation({
            auth,
            actionKey,
            businessId: b?.id || b?.sheetId || b?.tripId || b?.skuId || action,
            requestId,
          });
        }
      };
      if (post) {
        validate(key?.length >= 8 && auth.role === "admin");
        const replay = await beginIdempotency(
          tx,
          auth.userId,
          key,
          hash + ":" + auth.roleId,
          false,
          authorize,
        );
        if (replay) return replay;
      } else await authorize();
      const data = handler ? await handler(tx,auth,action,q,b,requestId,post) : post
        ? await modify(tx, auth.actorId, action, b, requestId)
        : await read(tx, auth, action, q);
      const body = envelope("OK", "成功", data, requestId);
      if (post) await finishIdempotency(tx, auth.userId, key, 200, body);
      return { status: 200, body };
      });
    } catch (err) {
      await recordDeniedAudit(db, err);
      throw err;
    }
  };
