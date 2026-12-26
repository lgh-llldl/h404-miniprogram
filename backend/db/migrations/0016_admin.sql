ALTER TABLE channel_pricing
 DROP CONSTRAINT channel_pricing_member_duration_seconds_check,
 ADD CHECK (member_duration_seconds BETWEEN 86400 AND 315360000),
 ADD COLUMN eta_minutes integer,
 ADD COLUMN timeout_minutes integer,
 ADD COLUMN phone_minutes integer;
ALTER TABLE membership_purchases
 DROP CONSTRAINT membership_purchases_price_fen_check,
 ADD CHECK (price_fen > 0),
 ADD COLUMN benefit_snapshot jsonb;
UPDATE membership_purchases p SET benefit_snapshot=to_jsonb(c)
 FROM channel_pricing c WHERE c.channel=p.channel AND c.revision=1;
ALTER TABLE memberships DROP CONSTRAINT memberships_check,
 ADD CHECK ((status='pending_payment' AND start_at IS NULL AND expires_at IS NULL)
 OR (start_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at>start_at)
 OR status IN ('expired','refunded'));
ALTER TABLE quotes DROP CONSTRAINT quotes_pass_leg,
 ADD CHECK ((add_on_plan_id IS NULL AND pass_fen=0)
 OR (add_on_plan_id IS NOT NULL AND pass_fen>0 AND NOT member_active));
ALTER TABLE merchants ADD COLUMN business_hours jsonb;
ALTER TABLE runners ADD COLUMN order_cap integer NOT NULL DEFAULT 5 CHECK(order_cap BETWEEN 1 AND 5);
CREATE FUNCTION check_runner_cap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status IN ('open','locked') AND NEW.order_count >
 (SELECT order_cap FROM runners WHERE id=NEW.runner_id FOR SHARE)
 THEN RAISE EXCEPTION 'runner order cap exceeded' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END
$$;
CREATE TRIGGER runner_cap BEFORE INSERT OR UPDATE ON runner_trips
 FOR EACH ROW EXECUTE FUNCTION check_runner_cap();
CREATE TABLE admin_cases (
 order_id text PRIMARY KEY REFERENCES orders(id),
 status text NOT NULL CHECK(status IN ('open','resolved','note')),
 note text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
