-- C03: redacted payment callback audit + nonce/callback-id dedupe (additive).
CREATE TABLE payment_callback_audits (
  id TEXT PRIMARY KEY,
  payment_id TEXT REFERENCES payments (id),
  provider TEXT NOT NULL CHECK (provider IN ('mock', 'wechat_v3', 'alipay')),
  callback_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('wechat_mock', 'alipay_mock')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  header_timestamp TIMESTAMPTZ,
  result TEXT NOT NULL CHECK (result IN (
    'accepted', 'duplicate_callback', 'rejected_signature', 'rejected_replay',
    'rejected_mismatch', 'recorded'
  )),
  redacted_payload JSONB NOT NULL,
  digest TEXT NOT NULL,
  UNIQUE (provider, callback_id)
);

CREATE INDEX payment_callback_audits_payment_idx
  ON payment_callback_audits (payment_id, received_at);
CREATE INDEX payment_callback_audits_received_idx
  ON payment_callback_audits (received_at);
