-- PG01-01: cancelled items are history. Keep delivery_items_active_merchant_order.
ALTER TABLE delivery_items DROP CONSTRAINT delivery_items_merchant_order_id_key;

-- PG01-03: allow multiple attempts, but only one successful payment per target.
CREATE UNIQUE INDEX payments_one_succeeded_order_idx
  ON payments (order_id) WHERE status = 'succeeded' AND order_id IS NOT NULL;
CREATE UNIQUE INDEX payments_one_succeeded_mp_idx
  ON payments (membership_purchase_id)
  WHERE status = 'succeeded' AND membership_purchase_id IS NOT NULL;

-- PG01-04: a quote is not the API idempotency key. Single use is unconfirmed.
CREATE INDEX orders_quote_idx ON orders (quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX orders_campus_fulfillment_idx
  ON orders (campus_id, fulfillment_status, created_at DESC);
CREATE INDEX inventory_reservations_sku_status_idx ON inventory_reservations (sku_id, status);
CREATE INDEX inventory_reservations_expiry_idx
  ON inventory_reservations (expires_at) WHERE status = 'reserved';
CREATE INDEX notification_jobs_due_idx ON notification_jobs (status, next_attempt_at);
CREATE INDEX refunds_order_idx ON refunds (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX refunds_membership_purchase_idx
  ON refunds (membership_purchase_id) WHERE membership_purchase_id IS NOT NULL;
CREATE INDEX refunds_status_created_idx ON refunds (status, created_at);

-- PG01-06: use the recorded version, never the latest price or a hard-coded rate.
ALTER TABLE quotes ADD CONSTRAINT quotes_pricing_fk
  FOREIGN KEY (channel, pricing_revision) REFERENCES channel_pricing (channel, revision);
ALTER TABLE orders ADD CONSTRAINT orders_pricing_fk
  FOREIGN KEY (channel, pricing_revision) REFERENCES channel_pricing (channel, revision);
ALTER TABLE runner_trips ADD CONSTRAINT runner_trips_tier_fk
  FOREIGN KEY (channel, pricing_revision, order_count)
  REFERENCES runner_trip_fee_tiers (channel, pricing_revision, order_count);

-- A single claim need not include a trip (DB_ER §4). Keep exception history intact.
ALTER TABLE delivery_tasks
  ADD CONSTRAINT delivery_tasks_pricing_fk
    FOREIGN KEY (channel, pricing_revision) REFERENCES channel_pricing (channel, revision),
  ADD CONSTRAINT delivery_tasks_assignment_check CHECK (
    (status <> 'unassigned' OR (runner_id IS NULL AND trip_id IS NULL))
    AND (status NOT IN ('assigned', 'picked_up', 'delivering', 'delivered') OR runner_id IS NOT NULL)
  ),
  ADD CONSTRAINT delivery_tasks_id_order_key UNIQUE (id, order_id);

ALTER TABLE merchant_orders ADD CONSTRAINT merchant_orders_id_order_key UNIQUE (id, order_id);
ALTER TABLE delivery_items
  ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  ADD CONSTRAINT delivery_items_task_order_fk
    FOREIGN KEY (task_id, order_id) REFERENCES delivery_tasks (id, order_id),
  ADD CONSTRAINT delivery_items_merchant_order_fk
    FOREIGN KEY (merchant_order_id, order_id) REFERENCES merchant_orders (id, order_id);

CREATE UNIQUE INDEX delivery_groups_members_one_joined_idx
  ON delivery_groups_members (merchant_order_id) WHERE join_status = 'joined';

-- PG01-08: membership purchases and goods orders are reconciled separately.
ALTER TABLE refunds ADD CONSTRAINT refunds_membership_target_check CHECK (
  membership_purchase_id IS NULL OR (merchant_order_id IS NULL AND order_item_id IS NULL)
);
