CREATE TABLE outbox_deliveries (
  consumer text NOT NULL,
  event_id text NOT NULL REFERENCES outbox_events(event_id),
  state text NOT NULL CHECK (state IN ('leased','retry','acked','dead')),
  attempts integer NOT NULL CHECK (attempts > 0),
  lease_token uuid,
  lease_until timestamptz,
  next_attempt_at timestamptz,
  PRIMARY KEY (consumer,event_id),
  CHECK ((state='leased')=(lease_token IS NOT NULL)),
  CHECK ((state='leased')=(lease_until IS NOT NULL)),
  CHECK ((state='retry')=(next_attempt_at IS NOT NULL))
);
CREATE INDEX outbox_lease_expiry ON outbox_deliveries(consumer,lease_until) WHERE state='leased';
CREATE INDEX outbox_claim_order ON outbox_events(created_at,event_id);

-- Direct task writes also occur outside the HTTP service.
CREATE FUNCTION emit_delivery_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text;
  body jsonb;
  entity text;
  eid text := 'evt_' || gen_random_uuid();
BEGIN
  IF TG_TABLE_NAME='delivery_tasks' THEN
    IF OLD.status IS NOT DISTINCT FROM NEW.status AND OLD.runner_id IS NOT DISTINCT FROM NEW.runner_id THEN RETURN NEW; END IF;
    entity := 'delivery_task';
    kind := CASE NEW.status WHEN 'assigned' THEN 'delivery.claimed'
      WHEN 'picked_up' THEN 'delivery.picked_up' WHEN 'delivered' THEN 'delivery.completed'
      WHEN 'unassigned' THEN NULL ELSE 'delivery.task_updated' END;
    body := jsonb_build_object('taskId',NEW.id,'channel',NEW.channel,'runnerId',NEW.runner_id,'status',NEW.status);
  ELSE
    IF OLD.dropoff_status IS NOT DISTINCT FROM NEW.dropoff_status OR NEW.dropoff_status NOT IN ('delivered','exception') THEN RETURN NEW; END IF;
    entity := 'delivery_item';
    kind := CASE NEW.dropoff_status WHEN 'delivered' THEN 'delivery.item_delivered' ELSE 'delivery.task_updated' END;
    body := jsonb_build_object('taskId',NEW.task_id,'merchantOrderId',NEW.merchant_order_id,'status',NEW.dropoff_status);
  END IF;
  IF kind IS NOT NULL THEN
    INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,aggregate_id,
      aggregate_version,request_id,payload,dedupe_key,status,created_at)
    VALUES(eid,kind,1,entity,NEW.id,NEW.version,eid,body || jsonb_build_object('orderId',NEW.order_id),
      concat_ws(':',kind,NEW.id,NEW.version,body->>'status'),'pending',clock_timestamp());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_event AFTER INSERT OR UPDATE ON delivery_tasks
  FOR EACH ROW EXECUTE FUNCTION emit_delivery_transition();
CREATE TRIGGER item_event AFTER INSERT OR UPDATE ON delivery_items
  FOR EACH ROW EXECUTE FUNCTION emit_delivery_transition();
