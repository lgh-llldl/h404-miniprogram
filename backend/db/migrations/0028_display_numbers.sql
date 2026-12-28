ALTER TABLE orders ADD COLUMN business_date date, ADD COLUMN display_order_no text,
  ADD CONSTRAINT display_number_format CHECK (display_order_no IS NULL OR
    (business_date IS NOT NULL AND display_order_no ~ '^([0-9]{3}|[1-9][0-9]{3})$'));
CREATE UNIQUE INDEX orders_daily_display_unique ON orders(business_date, display_order_no)
  WHERE display_order_no IS NOT NULL;
CREATE TABLE daily_order_counters (
  business_date date NOT NULL,
  channel text NOT NULL CHECK(channel IN ('hot_food','convenience')),
  ordinal bigint NOT NULL CHECK(ordinal >= 0),
  PRIMARY KEY(business_date,channel)
);
