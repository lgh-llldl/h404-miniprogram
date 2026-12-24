-- V1.4 2026-12-24. Existing quotes/orders.total_fen remains the goods leg.
BEGIN;

ALTER TABLE quotes
  ADD COLUMN add_on_plan_id TEXT REFERENCES membership_plans(id),
  ADD COLUMN pass_fen INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT quotes_pass_leg CHECK (
    (add_on_plan_id IS NULL AND pass_fen = 0) OR
    (add_on_plan_id IS NOT NULL AND pass_fen = 399 AND NOT member_active)
  );

ALTER TABLE membership_purchases
  ADD COLUMN order_id TEXT UNIQUE REFERENCES orders(id),
  ADD COLUMN agreed_at TIMESTAMPTZ;

CREATE UNIQUE INDEX membership_one_pending_purchase
  ON membership_purchases(user_id, channel) WHERE payment_status = 'unpaid';

-- 0001's unnamed multi-column XOR. Preserve both single-leg payment paths.
ALTER TABLE payments DROP CONSTRAINT payments_check,
  ADD CONSTRAINT payments_has_target CHECK (order_id IS NOT NULL OR membership_purchase_id IS NOT NULL);

CREATE UNIQUE INDEX payments_one_order_charge ON payments(order_id)
  WHERE order_id IS NOT NULL AND status IN ('created','pending','succeeded');
CREATE UNIQUE INDEX payments_one_pass_charge ON payments(membership_purchase_id)
  WHERE membership_purchase_id IS NOT NULL AND status IN ('created','pending','succeeded');

CREATE FUNCTION check_mock_payment_legs() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o orders%ROWTYPE;
  p membership_purchases%ROWTYPE;
  q quotes%ROWTYPE;
BEGIN
  IF NEW.order_id IS NOT NULL THEN
    SELECT * INTO STRICT o FROM orders WHERE id = NEW.order_id FOR UPDATE;
    SELECT * INTO q FROM quotes WHERE id = o.quote_id;
    IF (q.add_on_plan_id IS NOT NULL) <> (NEW.membership_purchase_id IS NOT NULL) THEN
      RAISE EXCEPTION 'payment does not match quoted legs';
    END IF;
  END IF;
  IF NEW.membership_purchase_id IS NOT NULL THEN
    SELECT * INTO STRICT p FROM membership_purchases WHERE id = NEW.membership_purchase_id FOR UPDATE;
    IF p.order_id IS DISTINCT FROM NEW.order_id OR
       (p.order_id IS NOT NULL AND (p.user_id <> o.customer_id OR p.channel <> o.channel
         OR p.plan_id IS DISTINCT FROM q.add_on_plan_id OR p.price_fen <> q.pass_fen)) THEN
      RAISE EXCEPTION 'membership purchase mismatch';
    END IF;
  END IF;
  IF NEW.amount_fen <> COALESCE(o.total_fen, 0) + COALESCE(p.price_fen, 0) THEN
    RAISE EXCEPTION 'payment amount mismatch';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mock_payment_legs BEFORE INSERT OR UPDATE OF order_id, membership_purchase_id, amount_fen
  ON payments FOR EACH ROW EXECUTE FUNCTION check_mock_payment_legs();

ALTER TABLE refunds ADD COLUMN payment_id TEXT REFERENCES payments(id);
CREATE INDEX refunds_by_payment ON refunds(payment_id);

-- Serialize ledger appends by cycle. A release can only undo that order's
-- outstanding reservation. Existing paid reservations survive cycle expiry.
CREATE FUNCTION check_noodle_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  m memberships%ROWTYPE;
  available BIGINT;
  reserved BIGINT;
  consumed BIGINT;
  granted BIGINT;
BEGIN
  UPDATE memberships SET version = version + 1, updated_at = now()
    WHERE id = NEW.membership_id AND user_id = NEW.user_id AND channel = 'convenience'
    RETURNING * INTO STRICT m;
  IF NEW.action IN ('grant', 'reserve') AND
     (m.status <> 'active' OR NOT (m.start_at <= now() AND now() < m.expires_at)) THEN
    RAISE EXCEPTION 'inactive membership';
  END IF;
  IF NEW.action NOT IN ('grant','expire') AND NOT EXISTS (
    SELECT 1 FROM orders WHERE id = NEW.order_id AND customer_id = NEW.user_id
      AND membership_id = m.id AND channel = m.channel
  ) THEN
    RAISE EXCEPTION 'noodle posting requires matching order';
  END IF;
  SELECT
    COALESCE(sum(CASE WHEN action IN ('grant','release','restore') THEN quantity
                      WHEN action IN ('reserve','expire') THEN -quantity ELSE 0 END),0),
    COALESCE(sum(CASE WHEN action = 'reserve' THEN quantity
                      WHEN action IN ('release','consume') THEN -quantity ELSE 0 END)
      FILTER (WHERE order_id = NEW.order_id),0),
    COALESCE(sum(CASE WHEN action = 'consume' THEN quantity
                      WHEN action = 'restore' THEN -quantity ELSE 0 END)
      FILTER (WHERE order_id = NEW.order_id),0),
    COALESCE(sum(quantity) FILTER (WHERE action = 'grant'),0)
    INTO available, reserved, consumed, granted
    FROM entitlement_ledger WHERE membership_id = m.id;
  IF (NEW.action = 'grant' AND (granted <> 0 OR NEW.quantity <> 5))
    OR (NEW.action IN ('reserve','expire') AND NEW.quantity > available)
    OR (NEW.action IN ('consume','release') AND NEW.quantity > reserved)
    OR (NEW.action = 'restore' AND NEW.quantity > consumed) THEN
    RAISE EXCEPTION 'invalid noodle ledger balance';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER noodle_balance BEFORE INSERT ON entitlement_ledger
  FOR EACH ROW EXECUTE FUNCTION check_noodle_posting();

COMMIT;
