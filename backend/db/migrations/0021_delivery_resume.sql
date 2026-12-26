-- Preserve 0008 pricing and snapshot validation on audited resume.
CREATE OR REPLACE FUNCTION price_trip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer; valid boolean; tasks jsonb;
BEGIN
 IF TG_OP='UPDATE' AND (OLD.locked_tasks IS NOT NULL OR OLD.status IN ('locked','completed','resolved')) AND
   (NEW.runner_id,NEW.channel,NEW.campus_id,NEW.locked_at) IS DISTINCT FROM
   (OLD.runner_id,OLD.channel,OLD.campus_id,OLD.locked_at) THEN
  RAISE EXCEPTION 'locked trip ownership is immutable';
 END IF;
 IF NEW.status='resolved' AND (TG_OP='INSERT' OR OLD.status NOT IN ('exception','resolved')) THEN
  RAISE EXCEPTION 'invalid trip resolution';
 END IF;
 IF TG_OP='UPDATE' AND OLD.status IN ('completed','resolved') THEN
  IF (OLD.channel,OLD.runner_id,OLD.order_count,OLD.reward_fen,OLD.pricing_revision,OLD.status)
   IS DISTINCT FROM (NEW.channel,NEW.runner_id,NEW.order_count,NEW.reward_fen,NEW.pricing_revision,NEW.status)
   THEN RAISE EXCEPTION 'completed trip is immutable'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (OLD.status='locked' OR OLD.locked_tasks IS NOT NULL) THEN
  NEW.reward_fen:=OLD.reward_fen;
  NEW.order_count:=OLD.order_count;
  NEW.pricing_revision:=OLD.pricing_revision;
  NEW.locked_tasks:=OLD.locked_tasks;
  IF OLD.status='exception' AND NEW.status='resolved' AND EXISTS(
   SELECT FROM settlement_entries WHERE settlement_key='trip:runner_payable:'||OLD.id
  ) THEN RETURN NEW; END IF;
  IF (OLD.status='exception' AND (NEW.status<>'locked'
      OR current_setting('h404.resume_trip',true) IS DISTINCT FROM OLD.id
      OR EXISTS(SELECT FROM delivery_tasks WHERE trip_id=OLD.id AND status='exception')))
   OR NEW.status NOT IN ('locked','completed')
   OR (NEW.runner_id,NEW.channel,NEW.campus_id) IS DISTINCT FROM (OLD.runner_id,OLD.channel,OLD.campus_id)
  THEN NEW.status:='exception'; RETURN NEW; END IF;
 END IF;
 IF NEW.status IN ('locked','completed') THEN
  SELECT count(DISTINCT o.id),jsonb_object_agg(d.id,o.id),
    bool_and((NEW.status='locked' OR (d.status='delivered' AND o.fulfillment_status='delivered'))
    AND o.payment_status IN ('paid','partially_refunded') AND d.channel=NEW.channel AND o.channel=NEW.channel
    AND d.runner_id IS NOT DISTINCT FROM NEW.runner_id AND d.campus_id=NEW.campus_id AND o.campus_id=NEW.campus_id)
  INTO n,tasks,valid FROM delivery_tasks d JOIN orders o ON o.id=d.order_id
  WHERE d.trip_id=NEW.id AND d.status<>'cancelled';
  IF NOT valid OR n NOT BETWEEN 1 AND 5 THEN NEW.status:='exception'; RETURN NEW; END IF;
  IF NEW.status='locked' AND OLD.status='open' THEN
   NEW.order_count:=n;
   NEW.locked_tasks:=tasks;
   NEW.locked_at:=clock_timestamp();
   SELECT reward_fen,pricing_revision INTO STRICT NEW.reward_fen,NEW.pricing_revision
    FROM runner_trip_fee_tiers WHERE channel=NEW.channel AND order_count=n ORDER BY pricing_revision DESC LIMIT 1;
  END IF;
  IF tasks IS DISTINCT FROM NEW.locked_tasks OR NEW.order_count<>n OR
     (NEW.status='completed' AND OLD.status<>'locked') THEN NEW.status:='exception'; RETURN NEW; END IF;
  IF NEW.status='locked' THEN RETURN NEW; END IF;
  PERFORM book('runner_payable','trip',NEW.id,NEW.channel,NEW.reward_fen,'runner',NEW.runner_id,
   jsonb_build_object('revision',NEW.pricing_revision,'count',n));
 END IF;
 RETURN NEW;
END $$;
