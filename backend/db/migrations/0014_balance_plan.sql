-- Compute verified offsets once per statement, avoiding a correlated verification per entry.
CREATE OR REPLACE VIEW finance_balance AS
 WITH offsets AS MATERIALIZED (
   SELECT x.business_ref_id FROM settlement_entries x LEFT JOIN verified_postings v ON v.id=x.id
   WHERE x.business_ref_type='merchant_order' AND x.status<>'void'
    AND x.entry_type IN ('goods_payable','reversal')
   GROUP BY x.business_ref_id
   HAVING bool_and(v.id IS NOT NULL) AND bool_or(x.entry_type='reversal') AND sum(x.amount_fen)=0
 )
 SELECT e.*, (e.entry_type='runner_payable' OR e.entry_type='compensation'
 OR (o.fulfillment_status='delivered' AND o.payment_status='paid' AND m.kitchen_status='ready'
 AND NOT EXISTS(SELECT FROM refunds r WHERE r.order_id=o.id AND r.status IN ('pending','refund_pending','succeeded')
 AND r.id NOT LIKE 'exc:%' AND r.refund_no NOT LIKE 'exc:%'))
 OR m.id IN (SELECT business_ref_id FROM offsets)) eligible
 FROM settlement_entries e LEFT JOIN merchant_orders m ON e.business_ref_type='merchant_order' AND m.id=e.business_ref_id
 LEFT JOIN orders o ON o.id=m.order_id;
