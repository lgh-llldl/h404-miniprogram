LOCK TABLE settlement_entries IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE VIEW verified_payables AS
 SELECT e.id FROM settlement_entries e JOIN payable_sources p
 ON p.original_id=e.id AND (p.source,p.ref,p.kind,p.party,p.owner_id)=
 (e.business_ref_type,e.business_ref_id,e.entry_type,e.counterparty_type,e.counterparty_id)
 WHERE (
   (e.business_ref_type='merchant_order' AND e.entry_type='goods_payable' AND e.counterparty_type='merchant'
    AND EXISTS(SELECT FROM merchant_orders m WHERE m.id=e.business_ref_id AND e.amount_fen>=0 AND m.channel=e.channel AND m.merchant_id=e.counterparty_id))
   OR (e.business_ref_type='trip' AND e.entry_type='runner_payable' AND e.counterparty_type='runner'
    AND EXISTS(SELECT FROM runner_trips t JOIN runner_trip_fee_tiers f
     USING(channel,pricing_revision,order_count)
     WHERE t.channel=e.channel AND t.id=e.business_ref_id AND t.runner_id=e.counterparty_id AND t.locked_at IS NOT NULL
      AND f.reward_fen=t.reward_fen AND (
       (t.status='completed' AND EXISTS (
         SELECT FROM delivery_tasks d JOIN orders o ON o.id=d.order_id
         WHERE d.trip_id=t.id AND d.status<>'cancelled'
         HAVING count(DISTINCT d.order_id)=t.order_count AND t.order_count>0
          AND bool_and(d.status='delivered' AND o.fulfillment_status='delivered'
            AND d.runner_id IS NOT DISTINCT FROM t.runner_id
            AND d.channel=t.channel AND o.channel=t.channel
            AND d.campus_id=t.campus_id AND o.campus_id=t.campus_id)
          AND (t.locked_tasks IS NULL OR t.locked_tasks=jsonb_object_agg(d.id,d.order_id))
       ) AND t.reward_fen=e.amount_fen)
       OR (t.status='resolved' AND t.locked_tasks IS NOT NULL AND
         e.snapshot @> jsonb_build_object('tripId',t.id,'approvedFen',e.amount_fen,'originalFen',t.reward_fen))))))
;


-- Preserve the reservation permanently for unverifiable legacy credits.
WITH invalid AS (
 UPDATE payable_sources SET original_id=NULL
 WHERE original_id IN (SELECT id FROM settlement_entries EXCEPT SELECT id FROM verified_payables)
 RETURNING source,ref,kind,party,owner_id
)
INSERT INTO finance_holds
 SELECT e.id,true FROM settlement_entries e JOIN invalid i ON
 (e.business_ref_type,e.business_ref_id,e.entry_type,e.counterparty_type,e.counterparty_id)
 =(i.source,i.ref,i.kind,i.party,i.owner_id)
 ON CONFLICT(entry_id) DO UPDATE SET frozen=true;

-- Only rows returned by reverse_goods receive provenance, never legacy keys.
CREATE TABLE balance_reversals (id text PRIMARY KEY REFERENCES settlement_entries);
CREATE OR REPLACE FUNCTION reverse_goods(mid text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM merchant_orders WHERE id=mid FOR UPDATE;
 WITH posted AS (
 INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,entry_type,amount_fen,
  counterparty_type,counterparty_id,settlement_key,status)
 SELECT gen_random_uuid(),'merchant_order',mid,channel,'reversal',-sum(amount_fen),
  counterparty_type,counterparty_id,'merchant_order:reversal:'||mid||':'||gen_random_uuid(),'recorded'
 FROM settlement_entries WHERE business_ref_type='merchant_order' AND business_ref_id=mid
  AND status<>'void' AND entry_type IN ('goods_payable','reversal')
 GROUP BY channel,counterparty_type,counterparty_id
 HAVING bool_or(entry_type='goods_payable') AND sum(amount_fen)>0
 RETURNING id)
 INSERT INTO balance_reversals SELECT id FROM posted;
END $$;

-- A07 reverses the outstanding goods balance once. Never choose a winner
-- among ambiguous historical debits, even when their sum fits the credit.
CREATE OR REPLACE VIEW matched_reversals AS
 WITH debits AS (
   SELECT r.*, count(b.id) OVER identity AS generated, count(*) OVER identity AS copies, sum(amount_fen) OVER identity AS net
   FROM settlement_entries r LEFT JOIN balance_reversals b USING(id) WHERE entry_type='reversal' AND status<>'void'
   WINDOW identity AS (PARTITION BY business_ref_type,business_ref_id)
 )
 SELECT r.id FROM debits r JOIN settlement_entries p
 ON (p.business_ref_type,p.business_ref_id,p.counterparty_type,p.counterparty_id,p.channel)
  = (r.business_ref_type,r.business_ref_id,r.counterparty_type,r.counterparty_id,r.channel)
 JOIN verified_payables v ON v.id=p.id
 JOIN merchant_orders m ON m.id=p.business_ref_id AND m.channel=p.channel
 WHERE p.entry_type='goods_payable' AND p.status<>'void'
 AND (r.copies=1 OR (r.copies=2 AND r.generated=1 AND p.amount_fen+r.net=0)) AND r.amount_fen<0 AND p.amount_fen+r.net>=0;

CREATE OR REPLACE VIEW finance_balance AS
 SELECT e.*, (e.entry_type='runner_payable' OR e.entry_type='compensation'
 OR (o.fulfillment_status='delivered' AND o.payment_status='paid' AND m.kitchen_status='ready'
 AND NOT EXISTS(SELECT FROM refunds r WHERE r.order_id=o.id AND r.status IN ('pending','refund_pending','succeeded')
 AND r.id NOT LIKE 'exc:%' AND r.refund_no NOT LIKE 'exc:%'))
 OR EXISTS(
   SELECT FROM settlement_entries x LEFT JOIN verified_postings v ON v.id=x.id
   WHERE x.business_ref_type='merchant_order' AND x.business_ref_id=m.id
    AND x.entry_type IN ('goods_payable','reversal') AND x.status<>'void'
   HAVING bool_and(v.id IS NOT NULL) AND bool_or(x.entry_type='reversal') AND sum(x.amount_fen)=0)) eligible
 FROM settlement_entries e LEFT JOIN merchant_orders m ON e.business_ref_type='merchant_order' AND m.id=e.business_ref_id
 LEFT JOIN orders o ON o.id=m.order_id;
