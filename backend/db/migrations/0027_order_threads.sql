-- Separate from immutable system notifications and delivery proof URLs.
ALTER TABLE delivery_tasks ADD COLUMN messaging_epoch bigint NOT NULL DEFAULT 0;
CREATE FUNCTION bump_messaging_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.runner_id IS DISTINCT FROM OLD.runner_id OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN
    NEW.messaging_epoch := OLD.messaging_epoch + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messaging_assignment BEFORE UPDATE ON delivery_tasks
FOR EACH ROW EXECUTE FUNCTION bump_messaging_epoch();

CREATE TABLE order_support_grants (
  id text PRIMARY KEY, order_id text NOT NULL REFERENCES orders(id),
  staff_id text NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX support_order_staff ON order_support_grants(order_id,staff_id);
CREATE TABLE order_threads (
  id text PRIMARY KEY, order_id text NOT NULL REFERENCES orders(id),
  customer_id text NOT NULL REFERENCES users(id), staff_id text NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK(kind IN ('merchant','runner','support')),
  scope_id text NOT NULL, epoch text NOT NULL,
  messages jsonb NOT NULL CHECK(jsonb_array_length(messages) BETWEEN 1 AND 60),
  customer_read integer NOT NULL DEFAULT 0, staff_read integer NOT NULL DEFAULT 0,
  UNIQUE(order_id,staff_id,kind,scope_id,epoch)
);
CREATE INDEX thread_customer ON order_threads(customer_id);
CREATE INDEX thread_staff ON order_threads(staff_id);
CREATE TABLE order_thread_actions (
  actor text NOT NULL, key_hash text NOT NULL, digest text NOT NULL,
  order_id text NOT NULL REFERENCES orders(id), action text NOT NULL,
  ref text NOT NULL, seq integer, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor,key_hash)
);
CREATE INDEX thread_rate ON order_thread_actions(actor,created_at);
