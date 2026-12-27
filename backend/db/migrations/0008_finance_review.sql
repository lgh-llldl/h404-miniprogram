-- A later cancellation cannot produce a standalone debit against unpaid money.
CREATE OR REPLACE VIEW finance_available AS
 SELECT e.*, (e.status='recorded' AND e.eligible IS TRUE AND NOT coalesce(h.frozen,false)
 AND NOT EXISTS (
   SELECT FROM settlement_entries pair
   LEFT JOIN finance_holds ph ON ph.entry_id=pair.id
   LEFT JOIN active_lines pl ON pl.entry_id=pair.id
   LEFT JOIN active_lines el ON el.entry_id=e.id
   LEFT JOIN finance_sheets ps ON ps.id=pl.sheet_id
   WHERE e.business_ref_type='merchant_order' AND pair.business_ref_type='merchant_order'
   AND pair.business_ref_id=e.business_ref_id AND pair.id<>e.id
   AND (pair.status<>'recorded' OR ph.frozen OR (pl.sheet_id IS DISTINCT FROM el.sheet_id AND
     (e.entry_type='goods_payable' OR coalesce(ps.status,'')<>'settled_mock')))
 )) available
 FROM finance_balance e LEFT JOIN finance_holds h ON h.entry_id=e.id;

CREATE OR REPLACE FUNCTION price_store(mid text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m merchant_orders; cost bigint; lines jsonb;
BEGIN
 SELECT * INTO STRICT m FROM merchant_orders WHERE id=mid FOR UPDATE;
 IF m.kitchen_status IN ('cancelled','rejected') OR NOT EXISTS(
 SELECT FROM orders WHERE id=m.order_id AND payment_status IN ('paid','partially_refunded')
 AND fulfillment_status NOT IN ('cancelled','exception')) THEN RETURN; END IF;
 SELECT sum(i.quantity::bigint*a.price_fen),jsonb_agg(jsonb_build_object(
 'skuId',i.sku_id,'quantity',i.quantity,'revision',a.revision,'priceFen',a.price_fen))
 INTO cost,lines FROM order_items i LEFT JOIN LATERAL (
 SELECT * FROM agreed_prices WHERE sku_id=i.sku_id
 ORDER BY (effective_at<=m.created_at) DESC,
 CASE WHEN effective_at<=m.created_at THEN -revision ELSE revision END LIMIT 1
 ) a ON true WHERE i.merchant_order_id=mid HAVING count(*)=count(a.price_fen);
 IF cost IS NOT NULL THEN
  PERFORM book('goods_payable','merchant_order',mid,m.channel,cost,'merchant',m.merchant_id,lines);
 END IF;
END $$;

DROP TRIGGER restore_prices ON orders;
CREATE TRIGGER restore_prices AFTER UPDATE ON orders FOR EACH ROW
 WHEN(OLD.payment_status='refund_pending' AND NEW.payment_status IN ('paid','partially_refunded'))
 EXECUTE FUNCTION restore_payables();

ALTER TABLE runner_trips DROP CONSTRAINT runner_trips_status_check,
 ADD CHECK(status IN ('open','locked','completed','cancelled','exception','resolved'));

CREATE OR REPLACE FUNCTION price_trip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer; valid boolean; tasks jsonb;
BEGIN
 IF TG_OP='UPDATE' AND (OLD.locked_tasks IS NOT NULL OR OLD.status IN ('locked','completed','resolved')) AND
   (NEW.runner_id,NEW.channel,NEW.campus_id,NEW.locked_at) IS DISTINCT FROM
   (OLD.runner_id,OLD.channel,OLD.campus_id,OLD.locked_at) THEN
  RAISE EXCEPTION 'locked trip ownership is immutable';
 END IF;
 IF NEW.status='resolved' AND (TG_OP='INSERT' OR OLD.status NOT IN ('exception','resolved')) THEN
  RAISE EXCEPTION 'invalid trip resolution';
 END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('completed','resolved') THEN
  IF (OLD.channel,OLD.runner_id,OLD.order_count,OLD.reward_fen,OLD.pricing_revision,OLD.status)
   IS DISTINCT FROM (NEW.channel,NEW.runner_id,NEW.order_count,NEW.reward_fen,NEW.pricing_revision,NEW.status)
   THEN RAISE EXCEPTION 'completed trip is immutable'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.status='locked' OR OLD.locked_tasks IS NOT NULL) THEN
  NEW.reward_fen:=OLD.reward_fen;
  NEW.order_count:=OLD.order_count;
  NEW.pricing_revision:=OLD.pricing_revision;
  NEW.locked_tasks:=OLD.locked_tasks;
  IF OLD.status='exception' AND NEW.status='resolved' AND EXISTS(
   SELECT FROM settlement_entries WHERE settlement_key='trip:runner_payable:'||OLD.id
  ) THEN RETURN NEW; END IF;
  IF OLD.status='exception' OR NEW.status NOT IN ('locked','completed')
   OR (NEW.runner_id,NEW.channel,NEW.campus_id) IS DISTINCT FROM (OLD.runner_id,OLD.channel,OLD.campus_id)
  THEN NEW.status:='exception'; RETURN NEW; END IF;
 END IF;
 IF NEW.status IN ('locked','completed') THEN
  SELECT count(DISTINCT o.id),jsonb_object_agg(d.id,o.id),
    bool_and((NEW.status='locked' OR (d.status='delivered' AND o.fulfillment_status='delivered'))
    AND o.payment_status IN ('paid','partially_refunded') AND d.channel=NEW.channel AND o.channel=NEW.channel
    AND d.runner_id IS NOT DISTINCT FROM NEW.runner_id AND d.campus_id=NEW.campus_id AND o.campus_id=NEW.campus_id)
  INTO n,tasks,valid FROM delivery_tasks d JOIN orders o ON o.id=d.order_id
  WHERE d.trip_id=NEW.id AND d.status<>'cancelled';
  IF NOT valid OR n NOT BETWEEN 1 AND 5 THEN NEW.status:='exception'; RETURN NEW; END IF;
  IF NEW.status='locked' AND OLD.status='open' THEN
   NEW.order_count:=n;
   NEW.locked_tasks:=tasks;
   NEW.locked_at:=clock_timestamp();
   SELECT reward_fen,pricing_revision INTO STRICT NEW.reward_fen,NEW.pricing_revision
    FROM runner_trip_fee_tiers WHERE channel=NEW.channel AND order_count=n ORDER BY pricing_revision DESC LIMIT 1;
  END IF;
  IF tasks IS DISTINCT FROM NEW.locked_tasks OR NEW.order_count<>n OR
     (NEW.status='completed' AND OLD.status<>'locked') THEN NEW.status:='exception'; RETURN NEW; END IF;
  IF NEW.status='locked' THEN RETURN NEW; END IF;
  PERFORM book('runner_payable','trip',NEW.id,NEW.channel,NEW.reward_fen,'runner',NEW.runner_id,
   jsonb_build_object('revision',NEW.pricing_revision,'count',n));
 END IF;
 RETURN NEW;
END $$;
