"use strict";

const maxAttempts = 5;

module.exports = function deliveries(db, scopeFor, envelope, authorize = require("./pg_auth").lockMerchantActor) {
  return async function consume(principal, action, input, bearer) {
    return db.withTransaction(async (tx) => {
      const auth = await authorize(tx, principal, bearer);
      const scope = scopeFor(auth);
      const consumer = auth.role + ":" + auth.actorId;
      const params = [...scope.params, consumer];
      const key = "$" + params.length;
      const source = "outbox_events oe " + (scope.join || "");
      if (action !== "claim") {
        const event = "$" + params.push(input.eventId);
        const token = "$" + params.push(input.leaseToken);
        const next =
          action === "ack"
            ? "'acked'"
            : "CASE WHEN attempts >= " +
              maxAttempts +
              " THEN 'dead' ELSE 'retry' END";
        return tx.one(
          `UPDATE outbox_deliveries d SET state=${next},
          lease_token=NULL, lease_until=NULL,
          next_attempt_at=CASE WHEN (${next})='retry'
            THEN clock_timestamp()+interval '1 second'*power(2,attempts-1) END
          FROM ${source} WHERE ${scope.clause} AND oe.event_id=d.event_id
            AND d.consumer=${key} AND d.event_id=${event} AND d.state='leased'
            AND d.lease_token::text=${token} AND d.lease_until>clock_timestamp()
          RETURNING d.state,d.attempts,d.next_attempt_at AS "nextAttemptAt"`,
          params,
        );
      }
      const limit = "$" + params.push(input.pageSize ?? 20);
      await tx.query(
        `UPDATE outbox_deliveries SET state='dead',lease_token=NULL,lease_until=NULL
        WHERE consumer=$1 AND state='leased' AND attempts >= $2 AND lease_until<=now()`,
        [consumer, maxAttempts],
      );
      // Recheck eligibility on conflict in case another poll committed after our snapshot.
      const due =
        "(d.state='retry' AND d.next_attempt_at<=now() OR d.state='leased' AND d.lease_until<=now())";
      const rows = await tx.many(
        `WITH candidates AS MATERIALIZED (
        SELECT oe.*${scope.select || ""}, o.channel AS business_channel, mp.order_id AS combined_order
        FROM ${source}
        LEFT JOIN membership_purchases mp ON mp.id=oe.payload->>'membershipPurchaseId'
        LEFT JOIN orders o ON o.id=oe.payload->>'orderId'
        LEFT JOIN outbox_deliveries d ON d.event_id=oe.event_id AND d.consumer=${key}
        WHERE ${scope.clause} AND (d.event_id IS NULL OR ${due} AND d.attempts<${maxAttempts})
        ORDER BY oe.created_at,oe.event_id LIMIT ${limit} FOR UPDATE OF oe SKIP LOCKED
      ), leased AS (
        INSERT INTO outbox_deliveries AS d(consumer,event_id,state,attempts,lease_token,lease_until)
        SELECT ${key},event_id,'leased',1,gen_random_uuid(),clock_timestamp()+interval '30 seconds' FROM candidates
        ON CONFLICT(consumer,event_id) DO UPDATE SET state='leased',attempts=d.attempts+1,
          lease_token=excluded.lease_token,lease_until=excluded.lease_until,next_attempt_at=NULL
        WHERE ${due} AND d.attempts<${maxAttempts}
        RETURNING *
      )
      SELECT c.*,l.attempts,l.lease_token,l.lease_until FROM candidates c JOIN leased l USING(event_id)
      ORDER BY c.created_at,c.event_id`,
        params,
      );
      return {
        items: rows.map((row) => {
          const event = envelope(row, auth);
          const data = event.data;
          event.parentOrderId = data.orderId ?? row.combined_order ?? null;
          event.subOrderId = data.merchantOrderId ?? null;
          event.businessType = row.aggregate_type.startsWith("membership")
            ? "membership"
            : row.business_channel ||
              (data.membershipPurchaseId
                ? "membership"
                : data.channel || row.aggregate_type);
          event.status =
            data.status || data.kitchenStatus || event.eventType.split(".")[1];
          return {
            event,
            attempts: row.attempts,
            leaseToken: row.lease_token,
            leaseUntil: row.lease_until,
          };
        }),
      };
    });
  };
};
