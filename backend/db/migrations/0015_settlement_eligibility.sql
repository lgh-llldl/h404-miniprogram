-- A later goods refund cancels the order but preserves delivered tasks.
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
          AND bool_and(d.status='delivered'
            AND d.runner_id IS NOT DISTINCT FROM t.runner_id
            AND d.channel=t.channel AND o.channel=t.channel
            AND d.campus_id=t.campus_id AND o.campus_id=t.campus_id)
          AND (t.locked_tasks IS NULL OR t.locked_tasks=jsonb_object_agg(d.id,d.order_id))
       ) AND t.reward_fen=e.amount_fen)
       OR (t.status='resolved' AND t.locked_tasks IS NOT NULL AND
         e.snapshot @> jsonb_build_object('tripId',t.id,'approvedFen',e.amount_fen,'originalFen',t.reward_fen))))))
;

CREATE OR REPLACE VIEW finance_available AS
 WITH checked AS MATERIALIZED (SELECT id FROM verified_postings)
 SELECT e.*, (e.status='recorded' AND e.eligible IS TRUE
 AND (
   -- Verified postings bind type, source, channel and owner to the original payable.
   (EXISTS (SELECT FROM checked WHERE id=e.id) AND (
     (e.counterparty_type='merchant' AND e.entry_type IN ('goods_payable','reversal'))
     OR (e.counterparty_type='runner' AND e.entry_type='runner_payable')))
   OR (e.entry_type='compensation' AND e.business_ref_type='adjustment' AND EXISTS (
     SELECT FROM settlement_entries src JOIN active_lines l ON l.entry_id=src.id
     JOIN finance_sheets s ON s.id=l.sheet_id
     JOIN audit_logs a ON a.business_id=src.id AND a.action='finance.adjust'
     WHERE src.id=e.snapshot->>'entryId' AND s.status='settled_mock'
       AND (s.owner_type,s.owner_id)=(e.counterparty_type,e.counterparty_id)
       AND (src.counterparty_type,src.counterparty_id,src.channel)=(s.owner_type,s.owner_id,e.channel)
       AND a.after_diff @> jsonb_build_object('value',jsonb_build_object('ref',e.business_ref_id),'deltaFen',e.amount_fen)
   ))
 ) AND NOT coalesce(h.frozen,false)
 AND NOT EXISTS (
   SELECT FROM settlement_entries pair
   LEFT JOIN finance_holds ph ON ph.entry_id=pair.id
   LEFT JOIN active_lines pl ON pl.entry_id=pair.id
   LEFT JOIN active_lines el ON el.entry_id=e.id
   LEFT JOIN finance_sheets ps ON ps.id=pl.sheet_id
   WHERE e.business_ref_type='merchant_order' AND pair.business_ref_type='merchant_order'
   AND pair.business_ref_id=e.business_ref_id AND pair.id<>e.id
   AND pair.entry_type IN ('goods_payable','reversal') AND pair.status<>'void'
   AND (NOT EXISTS (SELECT FROM checked WHERE id=pair.id)
     OR (pair.status<>'recorded' AND NOT (pair.status='paid_mock'
       AND e.entry_type='reversal' AND e.counterparty_type=pair.counterparty_type
       AND e.counterparty_id=pair.counterparty_id AND e.channel=pair.channel)) OR ph.frozen OR (
     -- A verified historical paid posting has no A07 line, even after its debit enters review.
     NOT (pair.status='paid_mock' AND pl.sheet_id IS NULL) AND
     pl.sheet_id IS DISTINCT FROM el.sheet_id AND
     (e.entry_type='goods_payable' OR coalesce(ps.status,'')<>'settled_mock')))
 )) available
 FROM finance_balance e LEFT JOIN finance_holds h ON h.entry_id=e.id;
