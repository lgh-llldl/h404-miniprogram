ALTER TABLE user_roles ADD valid_from timestamptz NOT NULL DEFAULT now(),
  ADD expires_at timestamptz, ADD CHECK (expires_at > valid_from);
CREATE TABLE sessions (
  auth_mode text NOT NULL CHECK(auth_mode IN ('mock','wechat')),
  app_id text NOT NULL,
  fixture boolean NOT NULL DEFAULT false,
  token_hash text PRIMARY KEY CHECK(length(token_hash)=64),
  role_id text NOT NULL REFERENCES user_roles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_role ON sessions(role_id);
CREATE TABLE role_applications (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK(role IN ('merchant','runner')),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  role_id text REFERENCES user_roles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pending_application ON role_applications(user_id,role) WHERE status='pending';
ALTER TABLE addresses ADD contact_name text, ADD contact_phone text, ADD is_default boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX default_address ON addresses(user_id) WHERE is_default AND status='active';

CREATE FUNCTION address_view(a addresses) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('addressId',a.id,'buildingId',a.building_id,'campusId',a.campus_id,
 'roomNo',a.room_no,'bedLabel',a.bed_label,'contactName',a.contact_name,'contactPhone',a.contact_phone,
 'isDefault',a.is_default)
$$;
ALTER TABLE orders ADD address_snapshot jsonb;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM orders o JOIN addresses a ON a.id=o.address_id
    WHERE a.user_id IS DISTINCT FROM o.customer_id
  ) THEN
    RAISE EXCEPTION 'Historical order address ownership mismatch';
  END IF;
END
$$;
UPDATE orders o SET address_snapshot=address_view(a) || '{"snapshotSource":"migration_backfill"}'::jsonb
FROM addresses a WHERE a.id=o.address_id AND a.user_id=o.customer_id;
ALTER TABLE orders ALTER address_snapshot SET NOT NULL;
CREATE FUNCTION freeze_address() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   SELECT address_view(a) || '{"snapshotSource":"order_created"}'::jsonb INTO STRICT NEW.address_snapshot FROM addresses a
     WHERE id=NEW.address_id AND user_id=NEW.customer_id AND status='active' FOR SHARE;
 ELSIF NEW.address_snapshot IS DISTINCT FROM OLD.address_snapshot
    OR NEW.address_id IS DISTINCT FROM OLD.address_id
    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
   RAISE EXCEPTION 'immutable order address';
 END IF;
 RETURN NEW;
END
$$;
CREATE TRIGGER freeze_address BEFORE INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION freeze_address();
