ALTER TABLE audit_logs ADD COLUMN refund_amounts jsonb;

CREATE VIEW verified_payables AS
 SELECT e.id FROM settlement_entries e JOIN payable_sources p
 ON p.original_id=e.id AND (p.source,p.ref,p.kind,p.party,p.owner_id)=
 (e.business_ref_type,e.business_ref_id,e.entry_type,e.counterparty_type,e.counterparty_id)
 WHERE (
   (e.business_ref_type='merchant_order' AND e.entry_type='goods_payable' AND e.counterparty_type='merchant'
    AND EXISTS(SELECT FROM merchant_orders m WHERE m.id=e.business_ref_id AND m.merchant_id=e.counterparty_id))
   OR (e.business_ref_type='trip' AND e.entry_type='runner_payable' AND e.counterparty_type='runner'
    AND EXISTS(SELECT FROM runner_trips t JOIN runner_trip_fee_tiers f
     USING(channel,pricing_revision,order_count)
     WHERE t.channel=e.channel AND t.id=e.business_ref_id AND t.runner_id=e.counterparty_id AND t.locked_at IS NOT NULL
      AND f.reward_fen=t.reward_fen AND (
       (t.status='completed' AND t.reward_fen=e.amount_fen)
       OR (t.status='resolved' AND t.locked_tasks IS NOT NULL AND
         e.snapshot @> jsonb_build_object('tripId',t.id,'approvedFen',e.amount_fen,'originalFen',t.reward_fen))))))
;

-- Keep the identity reserved even if an unfinished trip later completes.
UPDATE payable_sources p SET original_id=NULL WHERE original_id IS NOT NULL AND (
 NOT EXISTS (SELECT FROM verified_payables WHERE id=p.original_id)
 OR EXISTS (SELECT FROM payable_sources other WHERE (other.source,other.ref,other.kind)=(p.source,p.ref,p.kind)
 AND (other.party,other.owner_id)<>(p.party,p.owner_id)));

-- A later cancellation cannot produce a standalone debit against unpaid money.
CREATE OR REPLACE VIEW finance_available AS
 SELECT e.*, (e.status='recorded' AND e.eligible IS TRUE
 AND (e.entry_type NOT IN ('goods_payable','runner_payable') OR EXISTS
      (SELECT FROM verified_payables WHERE id=e.id)) AND NOT coalesce(h.frozen,false)
 AND NOT EXISTS (
   SELECT FROM settlement_entries pair
   LEFT JOIN finance_holds ph ON ph.entry_id=pair.id
   LEFT JOIN active_lines pl ON pl.entry_id=pair.id
   LEFT JOIN active_lines el ON el.entry_id=e.id
   LEFT JOIN finance_sheets ps ON ps.id=pl.sheet_id
   WHERE e.business_ref_type='merchant_order' AND pair.business_ref_type='merchant_order'
   AND pair.business_ref_id=e.business_ref_id AND pair.id<>e.id
   AND ((pair.entry_type='goods_payable' AND NOT EXISTS (SELECT FROM verified_payables WHERE id=pair.id))
     OR (pair.status<>'recorded' AND NOT (pair.status='paid_mock' AND pair.entry_type='goods_payable'
       AND e.entry_type='reversal' AND e.counterparty_type=pair.counterparty_type
       AND e.counterparty_id=pair.counterparty_id AND e.channel=pair.channel)) OR ph.frozen OR (pl.sheet_id IS DISTINCT FROM el.sheet_id AND
     (e.entry_type='goods_payable' OR coalesce(ps.status,'')<>'settled_mock')))
 )) available
 FROM finance_balance e LEFT JOIN finance_holds h ON h.entry_id=e.id;
