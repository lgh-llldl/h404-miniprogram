CREATE OR REPLACE VIEW finance_available AS
 WITH checked AS MATERIALIZED (SELECT id FROM verified_postings)
 SELECT e.*, (e.status='recorded' AND e.eligible IS TRUE
 AND (e.entry_type NOT IN ('goods_payable','runner_payable','reversal') OR EXISTS
      (SELECT FROM checked WHERE id=e.id)) AND NOT coalesce(h.frozen,false)
 AND NOT EXISTS (
   SELECT FROM settlement_entries pair
   LEFT JOIN finance_holds ph ON ph.entry_id=pair.id
   LEFT JOIN active_lines pl ON pl.entry_id=pair.id
   LEFT JOIN active_lines el ON el.entry_id=e.id
   LEFT JOIN finance_sheets ps ON ps.id=pl.sheet_id
   WHERE e.business_ref_type='merchant_order' AND pair.business_ref_type='merchant_order'
   AND pair.business_ref_id=e.business_ref_id AND pair.id<>e.id
   AND ((pair.entry_type IN ('goods_payable','reversal') AND NOT EXISTS (SELECT FROM checked WHERE id=pair.id))
     OR (pair.status<>'recorded' AND NOT (pair.status='paid_mock' AND pair.entry_type='goods_payable'
       AND e.entry_type='reversal' AND e.counterparty_type=pair.counterparty_type
       AND e.counterparty_id=pair.counterparty_id AND e.channel=pair.channel)) OR ph.frozen OR (
     -- A verified historical paid credit has no A07 line, even after its debit enters review.
     NOT (pair.status='paid_mock' AND pl.sheet_id IS NULL) AND
     pl.sheet_id IS DISTINCT FROM el.sheet_id AND
     (e.entry_type='goods_payable' OR coalesce(ps.status,'')<>'settled_mock')))
 )) available
 FROM finance_balance e LEFT JOIN finance_holds h ON h.entry_id=e.id;
