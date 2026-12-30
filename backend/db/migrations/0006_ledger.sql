ALTER TABLE settlement_entries DROP CONSTRAINT settlement_entries_entry_type_check,
 ADD COLUMN channel text CHECK(channel IN ('hot_food','convenience')),
 ALTER COLUMN amount_fen TYPE bigint,
 ADD COLUMN snapshot jsonb,
 ADD CHECK(entry_type IN ('goods_payable','runner_payable','delivery_fee_income','membership_income',
 'noodle_fee_income','refund','compensation','reversal','product_income','discount','exception_receipt'));
WITH sources(kind,ref,channel) AS (
 SELECT 'order',id,channel FROM orders UNION ALL
 SELECT 'merchant_order',id,channel FROM merchant_orders UNION ALL
 SELECT 'trip',id,channel FROM runner_trips UNION ALL
 SELECT 'membership_purchase',id,channel FROM membership_purchases UNION ALL
 SELECT 'payment',p.id,coalesce(o.channel,m.channel) FROM payments p
 LEFT JOIN orders o ON o.id=p.order_id LEFT JOIN membership_purchases m ON m.id=p.membership_purchase_id
 WHERE o.channel IS NULL OR m.channel IS NULL OR o.channel=m.channel UNION ALL
 SELECT 'refund',r.id,coalesce(o.channel,m.channel) FROM refunds r
 LEFT JOIN orders o ON o.id=r.order_id LEFT JOIN membership_purchases m ON m.id=r.membership_purchase_id
 WHERE o.channel IS NULL OR m.channel IS NULL OR o.channel=m.channel
)
UPDATE settlement_entries e SET channel=s.channel FROM sources s
 WHERE e.business_ref_type=s.kind AND e.business_ref_id=s.ref;
DO $$
DECLARE missing settlement_entries;
BEGIN
 SELECT * INTO missing FROM settlement_entries WHERE channel IS NULL LIMIT 1;
 IF FOUND THEN RAISE EXCEPTION '0006 unresolved settlement channel for entry % (% / %)',
  missing.id,missing.business_ref_type,missing.business_ref_id; END IF;
END $$;
ALTER TABLE settlement_entries ALTER COLUMN channel SET NOT NULL;
CREATE INDEX ledger_day ON settlement_entries(created_at,channel);
CREATE INDEX ledger_owner ON settlement_entries(counterparty_type,counterparty_id);
CREATE FUNCTION immutable_finance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'append only';
END $$;
CREATE TRIGGER immutable_entries BEFORE UPDATE OR DELETE ON settlement_entries
 FOR EACH ROW EXECUTE FUNCTION immutable_finance();

CREATE TABLE agreed_prices(
 sku_id text REFERENCES skus, revision integer NOT NULL, price_fen integer NOT NULL CHECK(price_fen>=0),
 effective_at timestamptz NOT NULL DEFAULT clock_timestamp(), changed_by text NOT NULL,
 PRIMARY KEY(sku_id,revision));
CREATE TRIGGER immutable_prices BEFORE UPDATE OR DELETE ON agreed_prices
 FOR EACH ROW EXECUTE FUNCTION immutable_finance();
CREATE TABLE finance_sheets(
 id text PRIMARY KEY DEFAULT gen_random_uuid(), week_start date NOT NULL,
 owner_type text NOT NULL, owner_id text NOT NULL, total_fen bigint NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','settled_mock','voided')));
CREATE UNIQUE INDEX active_week ON finance_sheets(week_start,owner_type,owner_id) WHERE status<>'voided';
CREATE TABLE finance_lines(entry_id text NOT NULL REFERENCES settlement_entries,
 sheet_id text NOT NULL REFERENCES finance_sheets, PRIMARY KEY(entry_id,sheet_id));
CREATE VIEW active_lines AS SELECT l.* FROM finance_lines l JOIN finance_sheets s ON s.id=l.sheet_id
 WHERE s.status<>'voided';

CREATE FUNCTION book(kind text, source text, ref text, business text, fen bigint,
 party text DEFAULT 'platform', owner_id text DEFAULT 'H404', details jsonb DEFAULT NULL)
 RETURNS void LANGUAGE sql AS $$
 INSERT INTO settlement_entries(id,business_ref_type,business_ref_id,channel,entry_type,amount_fen,
 counterparty_type,counterparty_id,settlement_key,status,snapshot)
 VALUES(gen_random_uuid(),source,ref,business,kind,fen,party,owner_id,source||':'||kind||':'||ref,'recorded',details)
 ON CONFLICT(settlement_key) DO NOTHING
$$;
CREATE FUNCTION book_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders; p membership_purchases;
BEGIN
 IF NEW.order_id IS NOT NULL THEN
  SELECT * INTO STRICT o FROM orders WHERE id=NEW.order_id;
  PERFORM book('product_income','payment',NEW.id,o.channel,o.subtotal_fen);
  PERFORM book('discount','payment',NEW.id,o.channel,-o.discount_fen);
  PERFORM book('delivery_fee_income','payment',NEW.id,o.channel,o.delivery_fee_fen);
  PERFORM book('noodle_fee_income','payment',NEW.id,o.channel,o.noodle_service_fee_fen);
 END IF;
 IF NEW.membership_purchase_id IS NOT NULL THEN
  SELECT * INTO STRICT p FROM membership_purchases WHERE id=NEW.membership_purchase_id;
  PERFORM book('membership_income','payment',NEW.id,p.channel,p.price_fen);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finance_payment AFTER INSERT OR UPDATE OF status ON payments
 FOR EACH ROW WHEN(NEW.status='succeeded') EXECUTE FUNCTION book_receipt();

CREATE FUNCTION book_refund() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE business text; cap integer; refunded bigint;
BEGIN
 IF NEW.order_id IS NOT NULL THEN
  SELECT channel,total_fen INTO STRICT business,cap FROM orders WHERE id=NEW.order_id FOR UPDATE;
 ELSE
  SELECT channel,price_fen INTO STRICT business,cap FROM membership_purchases WHERE id=NEW.membership_purchase_id FOR UPDATE;
 END IF;
 IF NEW.id NOT LIKE 'exc:%' AND NEW.refund_no NOT LIKE 'exc:%' THEN
  SELECT sum(amount_fen) INTO refunded FROM refunds WHERE status='succeeded'
   AND (order_id=NEW.order_id OR membership_purchase_id=NEW.membership_purchase_id)
   AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%';
  IF refunded>cap THEN RAISE EXCEPTION 'refund exceeds leg'; END IF;
 END IF;
 PERFORM book('refund','refund',NEW.id,business,-NEW.amount_fen,'platform','H404',
  jsonb_build_object('source',CASE WHEN NEW.id LIKE 'exc:%' OR NEW.refund_no LIKE 'exc:%' THEN 'exception'
    WHEN NEW.order_id IS NULL THEN 'membership' ELSE 'goods' END));
 RETURN NEW;
END $$;
CREATE TRIGGER finance_refund AFTER INSERT OR UPDATE OF status ON refunds
 FOR EACH ROW WHEN(NEW.status='succeeded') EXECUTE FUNCTION book_refund();

CREATE FUNCTION price_store(mid text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m merchant_orders; cost bigint; lines jsonb;
BEGIN
 SELECT * INTO STRICT m FROM merchant_orders WHERE id=mid FOR UPDATE;
 IF m.kitchen_status IN ('cancelled','rejected') OR NOT EXISTS(
 SELECT FROM orders WHERE id=m.order_id AND payment_status='paid'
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
CREATE FUNCTION restore_payables() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock_shared(404,708);
 PERFORM price_store(id) FROM merchant_orders WHERE order_id=NEW.id ORDER BY id;
 RETURN NEW;
END $$;
CREATE TRIGGER restore_prices AFTER UPDATE ON orders FOR EACH ROW
 WHEN(OLD.payment_status='refund_pending' AND NEW.payment_status='paid') EXECUTE FUNCTION restore_payables();

CREATE FUNCTION reverse_store() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e settlement_entries;
BEGIN
 FOR e IN SELECT s.* FROM settlement_entries s JOIN merchant_orders m ON m.id=s.business_ref_id
 WHERE s.entry_type='goods_payable' AND
 ((TG_TABLE_NAME='orders' AND m.order_id=NEW.id) OR (TG_TABLE_NAME='merchant_orders' AND m.id=NEW.id))
 LOOP
  PERFORM book('reversal','merchant_order',e.business_ref_id,e.channel,-e.amount_fen,'merchant',e.counterparty_id);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER reverse_order AFTER UPDATE ON orders FOR EACH ROW
 WHEN(NEW.payment_status='refunded' OR NEW.fulfillment_status='cancelled') EXECUTE FUNCTION reverse_store();
CREATE TRIGGER reverse_sub AFTER UPDATE ON merchant_orders FOR EACH ROW
 WHEN(NEW.kitchen_status IN ('cancelled','rejected')) EXECUTE FUNCTION reverse_store();

ALTER TABLE runner_trips ADD COLUMN locked_tasks jsonb;
UPDATE runner_trips t SET locked_tasks=(SELECT jsonb_object_agg(id,order_id) FROM delivery_tasks
 WHERE trip_id=t.id AND status<>'cancelled') WHERE t.status='locked';
CREATE FUNCTION price_trip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer; valid boolean; tasks jsonb;
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='completed' THEN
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
CREATE TRIGGER finance_trip BEFORE INSERT OR UPDATE ON runner_trips FOR EACH ROW EXECUTE FUNCTION price_trip();

CREATE VIEW finance_balance AS
 SELECT e.*, (e.entry_type='runner_payable' OR e.entry_type='compensation'
 OR (o.fulfillment_status='delivered' AND o.payment_status='paid' AND m.kitchen_status='ready'
 AND NOT EXISTS(SELECT FROM refunds r WHERE r.order_id=o.id AND r.status IN ('pending','refund_pending','succeeded')
 AND r.id NOT LIKE 'exc:%' AND r.refund_no NOT LIKE 'exc:%'))
 OR EXISTS(SELECT FROM settlement_entries x WHERE x.settlement_key='merchant_order:reversal:'||m.id)) eligible
 FROM settlement_entries e LEFT JOIN merchant_orders m ON e.business_ref_type='merchant_order' AND m.id=e.business_ref_id
 LEFT JOIN orders o ON o.id=m.order_id;
