-- A03: persist membership refund manual-review status used by the Mock contract.
-- pending_review is required when a paid pass has already applied delivery,
-- minimum-order waiver, or free noodle benefits. Unused refunds stay refund_pending.

ALTER TABLE refunds DROP CONSTRAINT refunds_status_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_status_check CHECK (
  status IN ('pending', 'pending_review', 'refund_pending', 'succeeded', 'failed', 'rejected')
);
