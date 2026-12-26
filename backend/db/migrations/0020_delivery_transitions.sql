-- Build the v1 snapshot before selecting the event type and dedupe key.
DROP TRIGGER claim_trip_snapshot ON outbox_events;
DROP FUNCTION snapshot_claim_trip();

CREATE OR REPLACE FUNCTION emit_delivery_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text;
  body jsonb;
  snapshot jsonb;
  entity text;
  eid text := 'evt_' || gen_random_uuid();
  event_key text;
BEGIN
  IF TG_TABLE_NAME='delivery_tasks' THEN
    IF OLD.status IS NOT DISTINCT FROM NEW.status AND OLD.runner_id IS NOT DISTINCT FROM NEW.runner_id
      AND (NEW.status <> 'assigned' OR OLD.trip_id IS NOT DISTINCT FROM NEW.trip_id) THEN RETURN NEW; END IF;
    entity := 'delivery_task';
    kind := CASE NEW.status WHEN 'picked_up' THEN 'delivery.picked_up'
      WHEN 'delivered' THEN 'delivery.completed' WHEN 'unassigned' THEN NULL ELSE 'delivery.task_updated' END;
    body := jsonb_build_object('taskId',NEW.id,'channel',NEW.channel,'runnerId',NEW.runner_id,'status',NEW.status);
    IF NEW.status='assigned' THEN
      -- AFTER ROW sees the whole assignment statement. Match A07 (0008)
      -- for open trips, preserving frozen terms once the trip is locked.
      SELECT jsonb_build_object('tripId',r.id,'tripOrderCount',terms.n,'rewardFen',terms.reward)
        INTO snapshot
        FROM runner_trips r
        CROSS JOIN LATERAL (
          SELECT r.order_count, r.reward_fen WHERE r.status <> 'open'
          UNION ALL
          (SELECT f.order_count, f.reward_fen FROM runner_trip_fee_tiers f
            WHERE r.status='open' AND f.channel=r.channel
              AND f.order_count=(SELECT count(DISTINCT d.order_id) FROM delivery_tasks d
                                 WHERE d.trip_id=r.id AND d.status<>'cancelled')
            ORDER BY f.pricing_revision DESC LIMIT 1)
        ) terms(n,reward)
        WHERE r.id=NEW.trip_id AND r.runner_id=NEW.runner_id
          AND terms.n BETWEEN 1 AND 5 AND terms.reward>0;
      IF snapshot IS NOT NULL THEN
        kind := 'delivery.claimed';
        body := body || snapshot;
        event_key := concat_ws(':',kind,NEW.id,NEW.trip_id);
      END IF;
    END IF;
  ELSE
    entity := 'delivery_item';
    body := jsonb_build_object('taskId',NEW.task_id,'merchantOrderId',NEW.merchant_order_id,'orderId',NEW.order_id);
    IF NEW.pickup_status='missing' AND OLD.pickup_status IS DISTINCT FROM NEW.pickup_status THEN
      INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,aggregate_id,
        aggregate_version,request_id,payload,dedupe_key,status,created_at)
      VALUES(eid,'delivery.task_updated',1,entity,NEW.id,NEW.version,eid,
        body || '{"stage":"pickup","status":"missing"}'::jsonb,
        concat_ws(':','delivery.task_updated',NEW.id,NEW.version,'pickup','missing'),'pending',clock_timestamp())
      ON CONFLICT(dedupe_key) DO NOTHING;
      eid := 'evt_' || gen_random_uuid();
    END IF;
    IF OLD.dropoff_status IS NOT DISTINCT FROM NEW.dropoff_status OR NEW.dropoff_status NOT IN ('delivered','exception') THEN RETURN NEW; END IF;
    kind := CASE NEW.dropoff_status WHEN 'delivered' THEN 'delivery.item_delivered' ELSE 'delivery.task_updated' END;
    body := body || jsonb_build_object('stage','dropoff','status',NEW.dropoff_status);
  END IF;
  IF kind IS NOT NULL THEN
    INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,aggregate_id,
      aggregate_version,request_id,payload,dedupe_key,status,created_at)
    VALUES(eid,kind,1,entity,NEW.id,NEW.version,eid,body || jsonb_build_object('orderId',NEW.order_id),
      coalesce(event_key,concat_ws(':',kind,NEW.id,NEW.version,body->>'status')),'pending',clock_timestamp())
    ON CONFLICT(dedupe_key) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
