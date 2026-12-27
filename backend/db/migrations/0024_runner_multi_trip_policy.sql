-- D04: runner multi-trip payout policy (additive; does not alter 0001-0023).
-- Default single_active_trip prevents 5×1-order arbitrage vs 1×5-order tiered payout.

INSERT INTO business_config (
  config_key, scope_type, scope_id, value_type, value_text, revision, effective_at, changed_by
) VALUES (
  'runner_multi_trip_mode', 'global', '', 'text', 'single_active_trip', 1,
  '-infinity'::timestamptz, 'system'
);
