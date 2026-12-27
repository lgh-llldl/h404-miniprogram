-- D09: Delivery proof photo, merchant order auto-completion, and customer messages
-- Additive migration; does not alter 0001-0024.

ALTER TABLE merchant_orders
  DROP CONSTRAINT IF EXISTS merchant_orders_kitchen_status_check;

ALTER TABLE merchant_orders
  ADD CONSTRAINT merchant_orders_kitchen_status_check
  CHECK (kitchen_status IN ('pending', 'accepted', 'preparing', 'ready', 'completed', 'rejected', 'cancelled'));

ALTER TABLE merchant_orders
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

ALTER TABLE delivery_items
  ADD COLUMN IF NOT EXISTS delivery_proof_url TEXT,
  ADD COLUMN IF NOT EXISTS delivery_proof_uploaded_at TIMESTAMPTZ;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS delivery_proof_url TEXT,
  ADD COLUMN IF NOT EXISTS delivery_proof_uploaded_at TIMESTAMPTZ;

CREATE TABLE delivery_proofs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES delivery_tasks (id),
  order_id TEXT NOT NULL REFERENCES orders (id),
  runner_id TEXT NOT NULL REFERENCES runners (id),
  content_type TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 5242880),
  data_base64 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX delivery_proofs_order_idx
  ON delivery_proofs (order_id, created_at DESC);

CREATE TABLE customer_messages (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES users (id),
  order_id TEXT NOT NULL REFERENCES orders (id),
  order_no TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('order_delivered')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) > 0 AND char_length(title) <= 100),
  content TEXT NOT NULL CHECK (char_length(btrim(content)) > 0 AND char_length(content) <= 500),
  photo_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);

CREATE INDEX customer_messages_customer_created_idx
  ON customer_messages (customer_id, created_at DESC);

CREATE INDEX customer_messages_customer_unread_idx
  ON customer_messages (customer_id)
  WHERE read_at IS NULL;

-- Preserve merchant settlement eligibility after merchant_orders auto-completes on delivery.
CREATE OR REPLACE VIEW finance_balance AS
 WITH offsets AS MATERIALIZED (
   SELECT x.business_ref_id FROM settlement_entries x LEFT JOIN verified_postings v ON v.id=x.id
   WHERE x.business_ref_type='merchant_order' AND x.status<>'void'
    AND x.entry_type IN ('goods_payable','reversal')
   GROUP BY x.business_ref_id
   HAVING bool_and(v.id IS NOT NULL) AND bool_or(x.entry_type='reversal') AND sum(x.amount_fen)=0
 )
 SELECT e.*, (e.entry_type='runner_payable' OR e.entry_type='compensation'
 OR (o.fulfillment_status='delivered' AND o.payment_status='paid' AND m.kitchen_status IN ('ready','completed')
 AND NOT EXISTS(SELECT FROM refunds r WHERE r.order_id=o.id AND r.status IN ('pending','refund_pending','succeeded')
 AND r.id NOT LIKE 'exc:%' AND r.refund_no NOT LIKE 'exc:%'))
 OR m.id IN (SELECT business_ref_id FROM offsets)) eligible
 FROM settlement_entries e LEFT JOIN merchant_orders m ON e.business_ref_type='merchant_order' AND m.id=e.business_ref_id
 LEFT JOIN orders o ON o.id=m.order_id;
