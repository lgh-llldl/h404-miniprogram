-- Snapshot the trip at claim time. Legacy single-task assignments may have no trip.
CREATE FUNCTION snapshot_claim_trip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE snapshot jsonb;
BEGIN
  SELECT jsonb_build_object('tripId',r.id,'tripOrderCount',r.order_count,'rewardFen',r.reward_fen)
    INTO snapshot FROM delivery_tasks t JOIN runner_trips r ON r.id=t.trip_id
    WHERE t.id=NEW.aggregate_id AND t.runner_id=r.runner_id;
  NEW.payload := NEW.payload || coalesce(snapshot,'{"tripPending":true}'::jsonb);
  RETURN NEW;
END $$;
CREATE TRIGGER claim_trip_snapshot BEFORE INSERT ON outbox_events
  FOR EACH ROW WHEN (NEW.event_type='delivery.claimed')
  EXECUTE FUNCTION snapshot_claim_trip();

CREATE FUNCTION emit_trip_exception() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE eid text := 'evt_' || gen_random_uuid();
BEGIN
  INSERT INTO outbox_events(event_id,event_type,schema_version,aggregate_type,aggregate_id,
    aggregate_version,request_id,payload,dedupe_key,status,created_at)
  VALUES(eid,'delivery.task_updated',1,'runner_trip',NEW.id,NEW.version,eid,
    jsonb_build_object('tripId',NEW.id,'status',NEW.status,'channel',NEW.channel),
    concat_ws(':','delivery.task_updated','trip',NEW.id,NEW.version,NEW.status),'pending',clock_timestamp());
  RETURN NEW;
END $$;
CREATE TRIGGER trip_exception AFTER UPDATE ON runner_trips FOR EACH ROW
  WHEN (NEW.status IN ('exception','resolved') AND NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION emit_trip_exception();
