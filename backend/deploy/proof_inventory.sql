-- Dry run only. Bind an approved UTC retention cutoff via psql -v cutoff=...
-- No IDs or photo contents in the output. Never delete a referenced proof.
BEGIN READ ONLY;
SELECT count(*) AS unreferenced, coalesce(sum(p.byte_size),0) AS bytes
FROM delivery_proofs p JOIN delivery_tasks t ON t.id=p.task_id AND t.order_id=p.order_id
WHERE t.status IN ('cancelled','delivered')
  AND p.created_at < least(:'cutoff'::timestamptz,now())
  AND NOT EXISTS (SELECT FROM orders WHERE delivery_proof_url='/api/v1/delivery-proofs/'||p.id)
  AND NOT EXISTS (SELECT FROM delivery_items WHERE delivery_proof_url='/api/v1/delivery-proofs/'||p.id)
  AND NOT EXISTS (SELECT FROM customer_messages WHERE photo_url='/api/v1/delivery-proofs/'||p.id);
ROLLBACK;
