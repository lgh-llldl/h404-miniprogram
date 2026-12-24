-- H404 PostgreSQL schema baseline V1.4
-- Migration: 0001_init
-- Amounts are integer fen (cents). No floating-point money columns.
-- JSONB is used only for outbox payloads, idempotent response replay, and audit diffs.
-- Core business state lives in normalized relational tables, never a single JSON snapshot.
-- Live payment, live membership billing, live settlement, auto voice call, and production
-- publish remain disabled. Payment channels in this baseline are wechat_mock / alipay_mock.

BEGIN;

CREATE TABLE schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  checksum TEXT
);

CREATE TABLE campuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE buildings (
  id TEXT PRIMARY KEY,
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (campus_id, name)
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  display_name TEXT,
  phone_masked TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE user_wechat_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  app_id TEXT NOT NULL,
  openid TEXT NOT NULL,
  unionid TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (app_id, openid)
);

CREATE TABLE user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  role TEXT NOT NULL CHECK (role IN ('customer', 'merchant', 'runner', 'admin', 'finance')),
  scope_id TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX user_roles_unique_scope
  ON user_roles (user_id, role, COALESCE(scope_id, ''));

CREATE TABLE addresses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  building_id TEXT NOT NULL REFERENCES buildings (id),
  room_no TEXT NOT NULL CHECK (room_no ~ '^[0-9]{3,4}$'),
  bed_label TEXT NOT NULL,
  contact_phone_masked TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE INDEX addresses_user_created_idx ON addresses (user_id, created_at DESC);

CREATE TABLE merchants (
  id TEXT PRIMARY KEY,
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  business_status TEXT NOT NULL CHECK (business_status IN ('open', 'paused', 'closed')),
  accept_mode TEXT NOT NULL DEFAULT 'auto' CHECK (accept_mode IN ('auto', 'manual')),
  accept_mode_version INTEGER NOT NULL DEFAULT 1 CHECK (accept_mode_version >= 1),
  pause_reason TEXT,
  capacity_limit INTEGER CHECK (capacity_limit IS NULL OR capacity_limit > 0),
  contact_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE INDEX merchants_campus_channel_idx ON merchants (campus_id, channel, business_status);

CREATE TABLE merchant_members (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  permission_scope TEXT NOT NULL CHECK (permission_scope IN ('operate', 'manage')),
  on_duty BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, user_id)
);

CREATE TABLE runners (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users (id),
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'suspended')),
  duty_scope TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE products (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  category_id TEXT NOT NULL,
  category_name TEXT NOT NULL,
  name TEXT NOT NULL,
  image_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('on_sale', 'off_sale', 'sold_out')),
  source_menu_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE INDEX products_merchant_status_idx ON products (merchant_id, status, category_id);

CREATE TABLE skus (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products (id),
  spec_label TEXT NOT NULL DEFAULT '',
  sale_price_fen INTEGER NOT NULL CHECK (sale_price_fen >= 0),
  inventory_mode TEXT NOT NULL CHECK (inventory_mode IN ('unlimited', 'tracked')),
  stock_qty INTEGER CHECK (stock_qty IS NULL OR stock_qty >= 0),
  status TEXT NOT NULL CHECK (status IN ('on_sale', 'off_sale', 'sold_out')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (product_id, spec_label)
);

CREATE TABLE coupons (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  channel TEXT CHECK (channel IS NULL OR channel IN ('hot_food', 'convenience')),
  discount_fen INTEGER NOT NULL DEFAULT 0 CHECK (discount_fen >= 0),
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE coupon_claims (
  id TEXT PRIMARY KEY,
  coupon_id TEXT NOT NULL REFERENCES coupons (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (coupon_id, user_id)
);

CREATE TABLE channel_pricing (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  min_subtotal_fen INTEGER NOT NULL CHECK (min_subtotal_fen >= 0),
  delivery_fee_fen INTEGER NOT NULL CHECK (delivery_fee_fen >= 0),
  member_min_subtotal_fen INTEGER NOT NULL CHECK (member_min_subtotal_fen >= 0),
  member_delivery_fee_fen INTEGER NOT NULL CHECK (member_delivery_fee_fen >= 0),
  member_price_fen INTEGER NOT NULL CHECK (member_price_fen >= 0),
  member_duration_seconds INTEGER NOT NULL CHECK (member_duration_seconds = 2592000),
  allow_cross_merchant BOOLEAN,
  noodle_free_uses_per_period INTEGER CHECK (noodle_free_uses_per_period IS NULL OR noodle_free_uses_per_period >= 0),
  noodle_service_fee_fen INTEGER CHECK (noodle_service_fee_fen IS NULL OR noodle_service_fee_fen >= 0),
  max_customer_orders_per_trip INTEGER NOT NULL DEFAULT 5 CHECK (max_customer_orders_per_trip = 5),
  effective_at TIMESTAMPTZ NOT NULL,
  changed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel, revision)
);

CREATE TABLE runner_trip_fee_tiers (
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  pricing_revision INTEGER NOT NULL CHECK (pricing_revision >= 1),
  order_count INTEGER NOT NULL CHECK (order_count BETWEEN 1 AND 5),
  reward_fen INTEGER NOT NULL CHECK (reward_fen > 0),
  PRIMARY KEY (channel, pricing_revision, order_count)
);

CREATE TABLE membership_plans (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL UNIQUE CHECK (channel IN ('hot_food', 'convenience')),
  price_fen INTEGER NOT NULL CHECK (price_fen = 399),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds = 2592000),
  auto_renew BOOLEAN NOT NULL DEFAULT FALSE CHECK (auto_renew = FALSE),
  noodle_free_uses_per_period INTEGER CHECK (noodle_free_uses_per_period IS NULL OR noodle_free_uses_per_period >= 0),
  rule_version INTEGER NOT NULL DEFAULT 1 CHECK (rule_version >= 1),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE membership_purchases (
  id TEXT PRIMARY KEY,
  purchase_no TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users (id),
  plan_id TEXT NOT NULL REFERENCES membership_plans (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  price_fen INTEGER NOT NULL CHECK (price_fen = 399),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('unpaid', 'paid', 'refund_pending', 'partially_refunded', 'refunded', 'closed')),
  membership_status TEXT NOT NULL CHECK (membership_status IN ('pending_payment', 'active', 'expired', 'refund_pending', 'refunded')),
  rule_version INTEGER NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE INDEX membership_purchases_user_created_idx ON membership_purchases (user_id, created_at DESC);

CREATE TABLE memberships (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  purchase_id TEXT NOT NULL UNIQUE REFERENCES membership_purchases (id),
  status TEXT NOT NULL CHECK (status IN ('pending_payment', 'active', 'expired', 'refund_pending', 'refunded')),
  start_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  used_delivery_waiver BOOLEAN NOT NULL DEFAULT FALSE,
  used_min_waiver BOOLEAN NOT NULL DEFAULT FALSE,
  used_noodle_free BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (
    (status IN ('pending_payment') AND start_at IS NULL AND expires_at IS NULL)
    OR (start_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at = start_at + INTERVAL '2592000 seconds')
    OR (status IN ('refunded', 'expired') )
  )
);

CREATE UNIQUE INDEX memberships_one_open_per_channel
  ON memberships (user_id, channel)
  WHERE status IN ('pending_payment', 'active', 'refund_pending');

CREATE INDEX memberships_user_channel_idx ON memberships (user_id, channel, status);

CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  address_id TEXT NOT NULL REFERENCES addresses (id),
  coupon_id TEXT REFERENCES coupons (id),
  subtotal_fen INTEGER NOT NULL CHECK (subtotal_fen >= 0),
  discount_fen INTEGER NOT NULL CHECK (discount_fen >= 0),
  delivery_fee_fen INTEGER NOT NULL CHECK (delivery_fee_fen >= 0),
  noodle_service_fee_fen INTEGER NOT NULL CHECK (noodle_service_fee_fen >= 0),
  total_fen INTEGER NOT NULL CHECK (total_fen >= 0),
  minimum_subtotal_fen INTEGER NOT NULL CHECK (minimum_subtotal_fen >= 0),
  member_active BOOLEAN NOT NULL,
  merchant_count INTEGER NOT NULL CHECK (merchant_count >= 1),
  pricing_revision INTEGER NOT NULL,
  noodle_qty INTEGER NOT NULL DEFAULT 0 CHECK (noodle_qty >= 0),
  noodle_free_qty INTEGER NOT NULL DEFAULT 0 CHECK (noodle_free_qty >= 0),
  noodle_paid_qty INTEGER NOT NULL DEFAULT 0 CHECK (noodle_paid_qty >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (noodle_free_qty + noodle_paid_qty = noodle_qty),
  CHECK (total_fen = subtotal_fen - discount_fen + delivery_fee_fen + noodle_service_fee_fen)
);

CREATE TABLE quote_items (
  id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL REFERENCES quotes (id) ON DELETE CASCADE,
  merchant_id TEXT NOT NULL REFERENCES merchants (id),
  sku_id TEXT NOT NULL REFERENCES skus (id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_fen INTEGER NOT NULL CHECK (unit_price_fen >= 0),
  line_subtotal_fen INTEGER NOT NULL CHECK (line_subtotal_fen >= 0),
  CHECK (line_subtotal_fen = unit_price_fen * quantity)
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES users (id),
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  address_id TEXT NOT NULL REFERENCES addresses (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  quote_id TEXT REFERENCES quotes (id),
  coupon_id TEXT REFERENCES coupons (id),
  subtotal_fen INTEGER NOT NULL CHECK (subtotal_fen >= 0),
  discount_fen INTEGER NOT NULL CHECK (discount_fen >= 0),
  delivery_fee_fen INTEGER NOT NULL CHECK (delivery_fee_fen >= 0),
  noodle_service_fee_fen INTEGER NOT NULL CHECK (noodle_service_fee_fen >= 0),
  total_fen INTEGER NOT NULL CHECK (total_fen >= 0),
  pricing_revision INTEGER NOT NULL,
  membership_id TEXT REFERENCES memberships (id),
  member_active_snapshot BOOLEAN NOT NULL DEFAULT FALSE,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('unpaid', 'paid', 'refund_pending', 'partially_refunded', 'refunded', 'closed')),
  fulfillment_status TEXT NOT NULL CHECK (fulfillment_status IN (
    'pending_payment', 'paid', 'preparing', 'ready', 'delivering', 'delivered', 'cancelled', 'exception'
  )),
  delivery_code_hash TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (total_fen = subtotal_fen - discount_fen + delivery_fee_fen + noodle_service_fee_fen)
);

CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC);
CREATE INDEX orders_channel_payment_idx ON orders (channel, payment_status, created_at DESC);

CREATE TABLE merchant_orders (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  merchant_id TEXT NOT NULL REFERENCES merchants (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  pickup_code TEXT NOT NULL,
  kitchen_status TEXT NOT NULL CHECK (kitchen_status IN ('pending', 'accepted', 'preparing', 'ready', 'rejected', 'cancelled')),
  accept_mode_snapshot TEXT NOT NULL CHECK (accept_mode_snapshot IN ('auto', 'manual')),
  accept_rule_version INTEGER NOT NULL,
  accepted_at TIMESTAMPTZ,
  accepted_by TEXT,
  accept_method TEXT CHECK (accept_method IS NULL OR accept_method IN ('auto', 'manual')),
  reject_reason TEXT,
  ready_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  UNIQUE (order_id, merchant_id),
  UNIQUE (merchant_id, pickup_code)
);

CREATE INDEX merchant_orders_merchant_status_idx
  ON merchant_orders (merchant_id, kitchen_status, created_at DESC);

CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  merchant_order_id TEXT REFERENCES merchant_orders (id),
  merchant_id TEXT NOT NULL REFERENCES merchants (id),
  sku_id TEXT NOT NULL REFERENCES skus (id),
  product_name_snapshot TEXT NOT NULL,
  spec_snapshot TEXT NOT NULL DEFAULT '',
  unit_price_fen INTEGER NOT NULL CHECK (unit_price_fen >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_subtotal_fen INTEGER NOT NULL CHECK (line_subtotal_fen >= 0),
  discount_alloc_fen INTEGER NOT NULL DEFAULT 0 CHECK (discount_alloc_fen >= 0),
  remark TEXT,
  noodle_service_qty INTEGER NOT NULL DEFAULT 0 CHECK (noodle_service_qty >= 0),
  noodle_free_qty INTEGER NOT NULL DEFAULT 0 CHECK (noodle_free_qty >= 0),
  noodle_paid_qty INTEGER NOT NULL DEFAULT 0 CHECK (noodle_paid_qty >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (line_subtotal_fen = unit_price_fen * quantity),
  CHECK (noodle_free_qty + noodle_paid_qty = noodle_service_qty)
);

CREATE INDEX order_items_order_idx ON order_items (order_id);
CREATE INDEX order_items_merchant_order_idx ON order_items (merchant_order_id);

CREATE TABLE inventory_reservations (
  id TEXT PRIMARY KEY,
  sku_id TEXT NOT NULL REFERENCES skus (id),
  order_item_id TEXT NOT NULL REFERENCES order_items (id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'confirmed', 'released', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (order_item_id)
);

CREATE TABLE entitlement_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  membership_id TEXT NOT NULL REFERENCES memberships (id),
  entitlement_type TEXT NOT NULL CHECK (entitlement_type IN ('noodle_free_use')),
  order_id TEXT REFERENCES orders (id),
  order_item_id TEXT REFERENCES order_items (id),
  action TEXT NOT NULL CHECK (action IN ('grant', 'reserve', 'consume', 'release', 'restore', 'expire')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  operation_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX entitlement_ledger_membership_idx ON entitlement_ledger (membership_id, created_at);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  payment_no TEXT NOT NULL UNIQUE,
  order_id TEXT REFERENCES orders (id),
  membership_purchase_id TEXT REFERENCES membership_purchases (id),
  channel TEXT NOT NULL CHECK (channel IN ('wechat_mock', 'alipay_mock')),
  channel_trade_no TEXT UNIQUE,
  amount_fen INTEGER NOT NULL CHECK (amount_fen >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  status TEXT NOT NULL CHECK (status IN ('created', 'pending', 'succeeded', 'failed', 'closed')),
  mock BOOLEAN NOT NULL DEFAULT TRUE CHECK (mock = TRUE),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (
    (order_id IS NOT NULL AND membership_purchase_id IS NULL)
    OR (order_id IS NULL AND membership_purchase_id IS NOT NULL)
  )
);

CREATE INDEX payments_order_idx ON payments (order_id);
CREATE INDEX payments_membership_purchase_idx ON payments (membership_purchase_id);

CREATE TABLE payment_reconciliations (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments (id),
  channel TEXT NOT NULL CHECK (channel IN ('wechat_mock', 'alipay_mock')),
  channel_trade_no TEXT,
  expected_amount_fen INTEGER NOT NULL CHECK (expected_amount_fen >= 0),
  reported_amount_fen INTEGER CHECK (reported_amount_fen IS NULL OR reported_amount_fen >= 0),
  result TEXT NOT NULL CHECK (result IN ('matched', 'amount_mismatch', 'duplicate', 'late', 'forged', 'pending')),
  raw_callback_digest TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX payment_reconciliations_payment_idx ON payment_reconciliations (payment_id, created_at);

CREATE TABLE refunds (
  id TEXT PRIMARY KEY,
  refund_no TEXT NOT NULL UNIQUE,
  order_id TEXT REFERENCES orders (id),
  membership_purchase_id TEXT REFERENCES membership_purchases (id),
  merchant_order_id TEXT REFERENCES merchant_orders (id),
  order_item_id TEXT REFERENCES order_items (id),
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  reason TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('wechat_mock', 'alipay_mock')),
  channel_refund_no TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'refund_pending', 'succeeded', 'failed', 'rejected')),
  mock BOOLEAN NOT NULL DEFAULT TRUE CHECK (mock = TRUE),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (
    (order_id IS NOT NULL AND membership_purchase_id IS NULL)
    OR (order_id IS NULL AND membership_purchase_id IS NOT NULL)
  )
);

CREATE TABLE refund_reconciliations (
  id TEXT PRIMARY KEY,
  refund_id TEXT NOT NULL REFERENCES refunds (id),
  expected_amount_fen INTEGER NOT NULL CHECK (expected_amount_fen > 0),
  reported_amount_fen INTEGER CHECK (reported_amount_fen IS NULL OR reported_amount_fen >= 0),
  result TEXT NOT NULL CHECK (result IN ('matched', 'amount_mismatch', 'duplicate', 'failed', 'pending')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE delivery_groups (
  id TEXT PRIMARY KEY,
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  building_id TEXT REFERENCES buildings (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  status TEXT NOT NULL CHECK (status IN ('open', 'sealed', 'cancelled')),
  rule_version INTEGER NOT NULL,
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE TABLE runner_trips (
  id TEXT PRIMARY KEY,
  runner_id TEXT NOT NULL REFERENCES runners (id),
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  order_count INTEGER NOT NULL CHECK (order_count BETWEEN 1 AND 5),
  reward_fen INTEGER NOT NULL CHECK (reward_fen > 0),
  pricing_revision INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'locked', 'completed', 'cancelled', 'exception')),
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE INDEX runner_trips_runner_status_idx ON runner_trips (runner_id, status, created_at DESC);

CREATE TABLE delivery_tasks (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  group_id TEXT REFERENCES delivery_groups (id),
  trip_id TEXT REFERENCES runner_trips (id),
  campus_id TEXT NOT NULL REFERENCES campuses (id),
  channel TEXT NOT NULL CHECK (channel IN ('hot_food', 'convenience')),
  runner_id TEXT REFERENCES runners (id),
  status TEXT NOT NULL CHECK (status IN ('unassigned', 'assigned', 'picked_up', 'delivering', 'delivered', 'cancelled', 'exception')),
  quoted_reward_fen INTEGER CHECK (quoted_reward_fen IS NULL OR quoted_reward_fen > 0),
  pricing_revision INTEGER NOT NULL,
  claimed_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
);

CREATE UNIQUE INDEX delivery_tasks_one_active_per_order
  ON delivery_tasks (order_id)
  WHERE status <> 'cancelled';

CREATE INDEX delivery_tasks_available_idx
  ON delivery_tasks (campus_id, channel, status, created_at)
  WHERE status = 'unassigned';

CREATE INDEX delivery_tasks_runner_status_idx ON delivery_tasks (runner_id, status, created_at DESC);

CREATE TABLE delivery_items (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES delivery_tasks (id),
  order_id TEXT NOT NULL REFERENCES orders (id),
  merchant_order_id TEXT NOT NULL REFERENCES merchant_orders (id),
  pickup_status TEXT NOT NULL CHECK (pickup_status IN ('pending', 'picked_up', 'missing', 'cancelled')),
  dropoff_status TEXT NOT NULL CHECK (dropoff_status IN ('pending', 'delivered', 'exception', 'cancelled')),
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (merchant_order_id)
);

CREATE UNIQUE INDEX delivery_items_active_merchant_order
  ON delivery_items (merchant_order_id)
  WHERE dropoff_status <> 'cancelled';

CREATE TABLE delivery_groups_members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES delivery_groups (id),
  merchant_order_id TEXT NOT NULL REFERENCES merchant_orders (id),
  join_status TEXT NOT NULL CHECK (join_status IN ('joined', 'removed')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, merchant_order_id)
);

CREATE TABLE settlement_entries (
  id TEXT PRIMARY KEY,
  business_ref_type TEXT NOT NULL,
  business_ref_id TEXT NOT NULL,
  counterparty_type TEXT NOT NULL CHECK (counterparty_type IN ('merchant', 'runner', 'platform', 'customer')),
  counterparty_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'goods_payable', 'runner_payable', 'delivery_fee_income', 'membership_income',
    'noodle_fee_income', 'refund', 'compensation', 'reversal'
  )),
  amount_fen INTEGER NOT NULL,
  settlement_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('recorded', 'pending_review', 'approved', 'paid_mock', 'void')),
  live_payout BOOLEAN NOT NULL DEFAULT FALSE CHECK (live_payout = FALSE),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE status_history (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  operator_id TEXT,
  reason TEXT,
  event_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX status_history_entity_idx ON status_history (entity_type, entity_id, created_at);

CREATE TABLE idempotency_keys (
  actor_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  http_status INTEGER,
  response_code TEXT,
  response_body JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE outbox_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version >= 1),
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL CHECK (aggregate_version >= 1),
  merchant_id TEXT REFERENCES merchants (id),
  request_id TEXT,
  payload JSONB NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'published', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);

CREATE INDEX outbox_events_status_created_idx ON outbox_events (status, created_at);
CREATE INDEX outbox_events_aggregate_idx ON outbox_events (aggregate_type, aggregate_id, aggregate_version);

CREATE TABLE notification_jobs (
  job_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES outbox_events (event_id),
  channel TEXT NOT NULL,
  recipient_ref TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  next_attempt_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'sent', 'failed_retryable', 'failed_final', 'cancelled')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notification_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES notification_jobs (job_id),
  provider_request_id TEXT,
  result_code TEXT,
  error_class TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE escalation_tasks (
  id TEXT PRIMARY KEY,
  business_type TEXT NOT NULL,
  business_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'done', 'cancelled')),
  cancelled_at TIMESTAMPTZ,
  unique_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX escalation_tasks_due_idx ON escalation_tasks (status, due_at);

CREATE TABLE printer_devices (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants (id),
  provider TEXT NOT NULL,
  device_ref TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mock BOOLEAN NOT NULL DEFAULT TRUE CHECK (mock = TRUE),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, device_ref)
);

CREATE TABLE business_config (
  config_key TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('global', 'channel', 'merchant', 'campus')),
  scope_id TEXT NOT NULL DEFAULT '',
  value_type TEXT NOT NULL CHECK (value_type IN ('int', 'bool', 'text', 'null')),
  value_int BIGINT,
  value_bool BOOLEAN,
  value_text TEXT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  effective_at TIMESTAMPTZ NOT NULL,
  changed_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (config_key, scope_type, scope_id, revision)
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  action TEXT NOT NULL,
  business_id TEXT,
  summary TEXT NOT NULL,
  before_diff JSONB,
  after_diff JSONB,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_business_idx ON audit_logs (business_id, created_at DESC);

CREATE TABLE feature_gates (
  gate_key TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL,
  note TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    gate_key NOT IN (
      'live_merchant_fulfillment',
      'live_membership_billing',
      'live_payment',
      'live_settlement',
      'auto_voice_call',
      'production_publish'
    )
    OR enabled = FALSE
  )
);

-- Confirmed V1.4 commercial parameters (integer fen).
INSERT INTO channel_pricing (
  id, channel, revision, min_subtotal_fen, delivery_fee_fen,
  member_min_subtotal_fen, member_delivery_fee_fen, member_price_fen,
  member_duration_seconds, allow_cross_merchant, noodle_free_uses_per_period,
  noodle_service_fee_fen, max_customer_orders_per_trip, effective_at, changed_by
) VALUES
  ('price_hot_food_r1', 'hot_food', 1, 1500, 100, 0, 0, 399, 2592000, TRUE, NULL, NULL, 5, TIMESTAMPTZ '2026-12-24T00:00:00Z', 'system'),
  ('price_convenience_r1', 'convenience', 1, 750, 50, 0, 0, 399, 2592000, NULL, 5, 100, 5, TIMESTAMPTZ '2026-12-24T00:00:00Z', 'system');

INSERT INTO runner_trip_fee_tiers (channel, pricing_revision, order_count, reward_fen) VALUES
  ('hot_food', 1, 1, 150),
  ('hot_food', 1, 2, 260),
  ('hot_food', 1, 3, 330),
  ('hot_food', 1, 4, 400),
  ('hot_food', 1, 5, 450),
  ('convenience', 1, 1, 120),
  ('convenience', 1, 2, 200),
  ('convenience', 1, 3, 270),
  ('convenience', 1, 4, 320),
  ('convenience', 1, 5, 350);

INSERT INTO membership_plans (
  id, channel, price_fen, duration_seconds, auto_renew, noodle_free_uses_per_period, rule_version, enabled
) VALUES
  ('plan_hot_food', 'hot_food', 399, 2592000, FALSE, NULL, 1, TRUE),
  ('plan_convenience', 'convenience', 399, 2592000, FALSE, 5, 1, TRUE);

INSERT INTO feature_gates (gate_key, enabled, note) VALUES
  ('live_merchant_fulfillment', FALSE, 'V1.4: live merchant fulfillment stays closed'),
  ('live_membership_billing', FALSE, 'V1.4: paid membership stays mock-only'),
  ('live_payment', FALSE, 'V1.4: WeChat/Alipay adapters are mock'),
  ('live_settlement', FALSE, 'V1.4: record payables only, no live payout'),
  ('auto_voice_call', FALSE, 'V1.4: auto voice call stays closed'),
  ('production_publish', FALSE, 'V1.4: production publish stays closed'),
  ('wechat_mock', TRUE, 'Phase-1 mock WeChat adapter enabled'),
  ('alipay_mock', TRUE, 'Phase-1 mock Alipay adapter enabled');

INSERT INTO schema_migrations (version, checksum)
VALUES ('0001_init', 'h404-v1.4-0001');

COMMIT;
