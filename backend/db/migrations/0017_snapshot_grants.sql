CREATE OR REPLACE FUNCTION check_noodle_posting() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF (NEW.action = 'grant' AND (granted <> 0 OR NOT EXISTS (
    SELECT 1 FROM membership_purchases p JOIN membership_plans plan ON plan.id = p.plan_id
    WHERE p.id = m.purchase_id AND plan.channel = m.channel AND plan.enabled
      AND COALESCE((p.benefit_snapshot->>'noodle_free_uses_per_period')::integer,
                   plan.noodle_free_uses_per_period) = NEW.quantity
  )))
    OR (NEW.action IN ('reserve','expire') AND NEW.quantity > available)
    OR (NEW.action IN ('consume','release') AND NEW.quantity > reserved)
    OR (NEW.action = 'restore' AND NEW.quantity > consumed) THEN
    RAISE EXCEPTION 'invalid noodle ledger balance';
  END IF;
  RETURN NEW;
END;
$$;
