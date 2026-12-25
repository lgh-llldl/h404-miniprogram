-- Preserve arbitrary legacy keys and all original entries. Reserve each identity once.
LOCK TABLE settlement_entries IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE payable_sources (
 source text, ref text, kind text, party text, owner_id text,
 original_id text REFERENCES settlement_entries DEFERRABLE INITIALLY DEFERRED,
 PRIMARY KEY(source,ref,kind,party,owner_id)
);
INSERT INTO payable_sources
 SELECT business_ref_type,business_ref_id,entry_type,counterparty_type,counterparty_id,
 CASE WHEN count(*)=1 THEN min(id) END
 FROM settlement_entries WHERE entry_type IN ('goods_payable','runner_payable')
 GROUP BY 1,2,3,4,5;

WITH prior AS (
 SELECT e.*,count(*) OVER(PARTITION BY business_ref_type,business_ref_id,entry_type) AS copies
 FROM settlement_entries e WHERE entry_type IN ('goods_payable','runner_payable')
)
INSERT INTO finance_holds
 SELECT e.id,true FROM prior e WHERE copies>1 OR NOT (
   (e.business_ref_type='merchant_order' AND e.entry_type='goods_payable' AND e.counterparty_type='merchant'
    AND EXISTS(SELECT FROM merchant_orders m WHERE m.id=e.business_ref_id AND m.merchant_id=e.counterparty_id))
   OR (e.business_ref_type='trip' AND e.entry_type='runner_payable' AND e.counterparty_type='runner'
    AND EXISTS(SELECT FROM runner_trips t JOIN runner_trip_fee_tiers f
     USING(channel,pricing_revision,order_count)
     WHERE t.id=e.business_ref_id AND t.runner_id=e.counterparty_id AND t.locked_at IS NOT NULL
      AND f.reward_fen=t.reward_fen AND (
       (t.status='completed' AND t.reward_fen=e.amount_fen)
       OR (t.status='resolved' AND t.locked_tasks IS NOT NULL AND
         e.snapshot @> jsonb_build_object('tripId',t.id,'approvedFen',e.amount_fen,'originalFen',t.reward_fen))))))
 ON CONFLICT(entry_id) DO UPDATE SET frozen=true;

CREATE FUNCTION reserve_payable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO payable_sources VALUES(NEW.business_ref_type,NEW.business_ref_id,NEW.entry_type,
  NEW.counterparty_type,NEW.counterparty_id,NEW.id) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- A key from an unrelated legacy posting must not silently swallow this posting.
 IF EXISTS(SELECT FROM settlement_entries WHERE settlement_key=NEW.settlement_key) THEN
  NEW.settlement_key:=NEW.settlement_key||':'||NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reserve_source BEFORE INSERT ON settlement_entries FOR EACH ROW
 WHEN(NEW.entry_type IN ('goods_payable','runner_payable')) EXECUTE FUNCTION reserve_payable();

-- Compute the outstanding balance including any old reversals, per actual payee.
CREATE FUNCTION reverse_goods(mid text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM merchant_orders WHERE id=mid FOR UPDATE;
 INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,entry_type,amount_fen,
  counterparty_type,counterparty_id,settlement_key,status)
 SELECT gen_random_uuid(),'merchant_order',mid,channel,'reversal',-sum(amount_fen),
  counterparty_type,counterparty_id,'merchant_order:reversal:'||mid||':'||gen_random_uuid(),'recorded'
 FROM settlement_entries WHERE business_ref_type='merchant_order' AND business_ref_id=mid
  AND status<>'void' AND entry_type IN ('goods_payable','reversal')
 GROUP BY channel,counterparty_type,counterparty_id
 HAVING bool_or(entry_type='goods_payable') AND sum(amount_fen)<>0;
END $$;

CREATE OR REPLACE FUNCTION reverse_store() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='orders' THEN
  PERFORM reverse_goods(id) FROM merchant_orders WHERE order_id=NEW.id ORDER BY id;
 ELSE
  PERFORM reverse_goods(NEW.id);
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION reverse_refunded_goods() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (SELECT total_fen FROM orders WHERE id=NEW.order_id) = (
   SELECT sum(amount_fen) FROM refunds WHERE order_id=NEW.order_id AND status='succeeded'
   AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%') THEN
  PERFORM reverse_goods(id) FROM merchant_orders WHERE order_id=NEW.order_id ORDER BY id;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE VIEW finance_balance AS
 SELECT e.*, (e.entry_type='runner_payable' OR e.entry_type='compensation'
 OR (o.fulfillment_status='delivered' AND o.payment_status='paid' AND m.kitchen_status='ready'
 AND NOT EXISTS(SELECT FROM refunds r WHERE r.order_id=o.id AND r.status IN ('pending','refund_pending','succeeded')
 AND r.id NOT LIKE 'exc:%' AND r.refund_no NOT LIKE 'exc:%'))
 OR EXISTS(SELECT FROM settlement_entries x WHERE x.business_ref_type='merchant_order' AND x.business_ref_id=m.id AND x.entry_type='reversal' AND x.status<>'void')) eligible
 FROM settlement_entries e LEFT JOIN merchant_orders m ON e.business_ref_type='merchant_order' AND m.id=e.business_ref_id
 LEFT JOIN orders o ON o.id=m.order_id;
CREATE OR REPLACE FUNCTION guard_trip_tasks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM runner_trips WHERE id IN (
    CASE WHEN TG_OP<>'INSERT' THEN OLD.trip_id END,
    CASE WHEN TG_OP<>'DELETE' THEN NEW.trip_id END) ORDER BY id FOR UPDATE;
 IF EXISTS(SELECT FROM runner_trips WHERE id IN (
    CASE WHEN TG_OP<>'INSERT' THEN OLD.trip_id END,
    CASE WHEN TG_OP<>'DELETE' THEN NEW.trip_id END)
    AND status IN ('completed','resolved')) THEN RAISE EXCEPTION 'completed trip tasks are immutable'; END IF;
 IF TG_OP<>'UPDATE' OR (OLD.trip_id,OLD.order_id,OLD.runner_id,OLD.channel,OLD.campus_id,OLD.id,OLD.status='cancelled')
   IS DISTINCT FROM (NEW.trip_id,NEW.order_id,NEW.runner_id,NEW.channel,NEW.campus_id,NEW.id,NEW.status='cancelled') THEN
  UPDATE runner_trips SET status='exception' WHERE status='locked' AND id IN (
   CASE WHEN TG_OP<>'INSERT' THEN OLD.trip_id END,CASE WHEN TG_OP<>'DELETE' THEN NEW.trip_id END);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
DROP TRIGGER protect_completed_trip ON runner_trips;
CREATE TRIGGER protect_completed_trip BEFORE DELETE ON runner_trips
 FOR EACH ROW WHEN(OLD.status IN ('completed','resolved')) EXECUTE FUNCTION immutable_finance();
CREATE TRIGGER protect_trip_snapshot BEFORE UPDATE ON runner_trips
 FOR EACH ROW WHEN(OLD.status IN ('completed','resolved') AND OLD.locked_tasks IS DISTINCT FROM NEW.locked_tasks)
 EXECUTE FUNCTION immutable_finance();

-- New task quotes reference the single-order runner tier. Keep old task values intact.
ALTER TABLE delivery_tasks DROP CONSTRAINT delivery_tasks_pricing_fk,
 ADD COLUMN quote_order_count integer NOT NULL DEFAULT 1 CHECK(quote_order_count=1);
ALTER TABLE delivery_tasks ADD CONSTRAINT delivery_tasks_pricing_fk
 FOREIGN KEY(channel,pricing_revision,quote_order_count)
 REFERENCES runner_trip_fee_tiers(channel,pricing_revision,order_count) NOT VALID;
