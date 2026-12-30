-- Separate mutable review state from immutable postings.
CREATE TABLE finance_holds (
 entry_id text PRIMARY KEY REFERENCES settlement_entries,
 frozen boolean NOT NULL
);
CREATE TRIGGER immutable_lines BEFORE UPDATE OR DELETE ON finance_lines
 FOR EACH ROW EXECUTE FUNCTION immutable_finance();
CREATE INDEX finance_sheet_lines ON finance_lines(sheet_id);
CREATE INDEX trip_tasks ON delivery_tasks(trip_id);
CREATE INDEX ledger_source ON settlement_entries(business_ref_type,business_ref_id);

-- A later cancellation cannot produce a standalone debit against unpaid money.
CREATE VIEW finance_available AS
 SELECT e.*, (e.eligible IS TRUE AND NOT coalesce(h.frozen,false)
 AND NOT EXISTS (
   SELECT FROM settlement_entries pair
   LEFT JOIN finance_holds ph ON ph.entry_id=pair.id
   LEFT JOIN active_lines pl ON pl.entry_id=pair.id
   LEFT JOIN active_lines el ON el.entry_id=e.id
   LEFT JOIN finance_sheets ps ON ps.id=pl.sheet_id
   WHERE e.business_ref_type='merchant_order' AND pair.business_ref_type='merchant_order'
   AND pair.business_ref_id=e.business_ref_id AND pair.id<>e.id
   AND (ph.frozen OR (pl.sheet_id IS DISTINCT FROM el.sheet_id AND
     (e.entry_type='goods_payable' OR coalesce(ps.status,'')<>'settled_mock')))
 )) available
 FROM finance_balance e LEFT JOIN finance_holds h ON h.entry_id=e.id;

CREATE FUNCTION guard_trip_tasks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM runner_trips WHERE id IN (
    CASE WHEN TG_OP<>'INSERT' THEN OLD.trip_id END,
    CASE WHEN TG_OP<>'DELETE' THEN NEW.trip_id END) ORDER BY id FOR UPDATE;
 IF EXISTS(SELECT FROM runner_trips WHERE id IN (
    CASE WHEN TG_OP<>'INSERT' THEN OLD.trip_id END,
    CASE WHEN TG_OP<>'DELETE' THEN NEW.trip_id END)
    AND status='completed') THEN RAISE EXCEPTION 'completed trip tasks are immutable'; END IF;
 IF TG_OP<>'UPDATE' OR (OLD.trip_id,OLD.order_id,OLD.runner_id,OLD.channel,OLD.campus_id,OLD.id,OLD.status='cancelled')
   IS DISTINCT FROM (NEW.trip_id,NEW.order_id,NEW.runner_id,NEW.channel,NEW.campus_id,NEW.id,NEW.status='cancelled') THEN
  UPDATE runner_trips SET status='exception' WHERE status='locked' AND id IN (
   CASE WHEN TG_OP<>'INSERT' THEN OLD.trip_id END,CASE WHEN TG_OP<>'DELETE' THEN NEW.trip_id END);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_trip_tasks BEFORE INSERT OR UPDATE OR DELETE ON delivery_tasks
 FOR EACH ROW EXECUTE FUNCTION guard_trip_tasks();
CREATE TRIGGER protect_completed_trip BEFORE DELETE ON runner_trips
 FOR EACH ROW WHEN(OLD.status='completed') EXECUTE FUNCTION immutable_finance();

CREATE FUNCTION audit_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO audit_logs(id,actor_id,action,business_id,summary,after_diff)
 VALUES(gen_random_uuid(),'system','ledger.post',NEW.business_ref_id,NEW.entry_type,
 jsonb_build_object('entryId',NEW.id,'deltaFen',NEW.amount_fen));
 RETURN NEW;
END $$;
CREATE TRIGGER log_posting AFTER INSERT ON settlement_entries FOR EACH ROW EXECUTE FUNCTION audit_posting();

CREATE FUNCTION audit_availability() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO audit_logs(id,actor_id,action,business_id,summary,before_diff,after_diff)
 VALUES(gen_random_uuid(),'system','ledger.availability',NEW.id,'order state transition',
 jsonb_build_object('payment',OLD.payment_status,'fulfillment',OLD.fulfillment_status),
 jsonb_build_object('payment',NEW.payment_status,'fulfillment',NEW.fulfillment_status,'deltaFen',0));
 RETURN NEW;
END $$;
CREATE TRIGGER log_availability AFTER UPDATE ON orders FOR EACH ROW
 WHEN(OLD.payment_status IS DISTINCT FROM NEW.payment_status OR OLD.fulfillment_status IS DISTINCT FROM NEW.fulfillment_status)
 EXECUTE FUNCTION audit_availability();

-- Cumulative partial refunds can reach the original goods amount before the
-- fulfillment handler writes its final cancellation. Reuse the same reversal key.
CREATE FUNCTION reverse_refunded_goods() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e settlement_entries;
BEGIN
 IF (SELECT total_fen FROM orders WHERE id=NEW.order_id) = (
   SELECT sum(amount_fen) FROM refunds WHERE order_id=NEW.order_id AND status='succeeded'
   AND id NOT LIKE 'exc:%' AND refund_no NOT LIKE 'exc:%') THEN
  FOR e IN SELECT s.* FROM merchant_orders m JOIN settlement_entries s
   ON s.business_ref_id=m.id AND s.entry_type='goods_payable' WHERE m.order_id=NEW.order_id
  LOOP
   PERFORM book('reversal','merchant_order',e.business_ref_id,e.channel,-e.amount_fen,'merchant',e.counterparty_id);
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER refund_goods AFTER INSERT OR UPDATE OF status ON refunds FOR EACH ROW
 WHEN(NEW.status='succeeded' AND NEW.order_id IS NOT NULL AND NEW.id NOT LIKE 'exc:%' AND NEW.refund_no NOT LIKE 'exc:%')
 EXECUTE FUNCTION reverse_refunded_goods();
