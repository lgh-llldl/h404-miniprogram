-- D01: 顾客少餐/售后反馈持久化（仅新增，不改既有迁移）
-- 同一订单同时只允许一条进行中的售后；关闭后可再开。

CREATE TABLE after_sales_tickets (
  id TEXT PRIMARY KEY,
  ticket_no TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL REFERENCES orders (id),
  customer_id TEXT NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL CHECK (kind IN ('missing_item', 'other')),
  description TEXT NOT NULL CHECK (
    char_length(btrim(description)) > 0 AND char_length(description) <= 500
  ),
  status TEXT NOT NULL CHECK (status IN ('open', 'in_review', 'resolved', 'closed', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  CHECK (
    (status IN ('open', 'in_review') AND closed_at IS NULL)
    OR (status IN ('resolved', 'closed', 'rejected'))
  )
);

CREATE INDEX after_sales_tickets_customer_created_idx
  ON after_sales_tickets (customer_id, created_at DESC);

CREATE INDEX after_sales_tickets_order_created_idx
  ON after_sales_tickets (order_id, created_at DESC);

-- 禁止同一订单并存多条进行中的售后（串行与并发均靠此约束兜底）
CREATE UNIQUE INDEX after_sales_one_active_per_order
  ON after_sales_tickets (order_id)
  WHERE status IN ('open', 'in_review');
