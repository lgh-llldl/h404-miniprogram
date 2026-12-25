-- A07 reverses the outstanding goods balance once. Never choose a winner
-- among ambiguous historical debits, even when their sum fits the credit.
CREATE VIEW matched_reversals AS
 WITH debits AS (
   SELECT r.*, count(*) OVER identity AS copies, sum(amount_fen) OVER identity AS net
   FROM settlement_entries r WHERE entry_type='reversal' AND status<>'void'
   WINDOW identity AS (PARTITION BY business_ref_type,business_ref_id)
 )
 SELECT r.id FROM debits r JOIN settlement_entries p
 ON (p.business_ref_type,p.business_ref_id,p.counterparty_type,p.counterparty_id,p.channel)
  = (r.business_ref_type,r.business_ref_id,r.counterparty_type,r.counterparty_id,r.channel)
 JOIN verified_payables v ON v.id=p.id
 JOIN merchant_orders m ON m.id=p.business_ref_id AND m.channel=p.channel
 WHERE p.entry_type='goods_payable' AND p.status<>'void'
 AND r.copies=1 AND r.amount_fen<0 AND p.amount_fen+r.net>=0;

-- An orphan must stay quarantined even if a credit is posted later.
CREATE TABLE quarantined_reversals (id text PRIMARY KEY REFERENCES settlement_entries);
INSERT INTO quarantined_reversals
 SELECT id FROM settlement_entries WHERE entry_type='reversal' AND status<>'void'
 EXCEPT SELECT id FROM matched_reversals;
INSERT INTO finance_holds SELECT id,true FROM quarantined_reversals
 ON CONFLICT(entry_id) DO UPDATE SET frozen=true;

CREATE VIEW verified_postings AS
 SELECT id FROM verified_payables
 UNION ALL
 SELECT id FROM matched_reversals r WHERE NOT EXISTS
 (SELECT FROM quarantined_reversals q WHERE q.id=r.id);

CREATE VIEW report_entries AS
 SELECT * FROM settlement_entries e WHERE status<>'void' AND
 (entry_type NOT IN ('goods_payable','runner_payable','reversal')
  OR EXISTS(SELECT FROM verified_postings WHERE id=e.id));

CREATE OR REPLACE VIEW finance_available AS
 SELECT e.*, (e.status='recorded' AND e.eligible IS TRUE
 AND (e.entry_type NOT IN ('goods_payable','runner_payable','reversal') OR EXISTS
      (SELECT FROM verified_postings WHERE id=e.id)) AND NOT coalesce(h.frozen,false)
 AND NOT EXISTS (
   SELECT FROM settlement_entries pair
   LEFT JOIN finance_holds ph ON ph.entry_id=pair.id
   LEFT JOIN active_lines pl ON pl.entry_id=pair.id
   LEFT JOIN active_lines el ON el.entry_id=e.id
   LEFT JOIN finance_sheets ps ON ps.id=pl.sheet_id
   WHERE e.business_ref_type='merchant_order' AND pair.business_ref_type='merchant_order'
   AND pair.business_ref_id=e.business_ref_id AND pair.id<>e.id
   AND ((pair.entry_type IN ('goods_payable','reversal') AND NOT EXISTS (SELECT FROM verified_postings WHERE id=pair.id))
     OR (pair.status<>'recorded' AND NOT (pair.status='paid_mock' AND pair.entry_type='goods_payable'
       AND e.entry_type='reversal' AND e.counterparty_type=pair.counterparty_type
       AND e.counterparty_id=pair.counterparty_id AND e.channel=pair.channel)) OR ph.frozen OR (pl.sheet_id IS DISTINCT FROM el.sheet_id AND
     (e.entry_type='goods_payable' OR coalesce(ps.status,'')<>'settled_mock')))
 )) available
 FROM finance_balance e LEFT JOIN finance_holds h ON h.entry_id=e.id;
