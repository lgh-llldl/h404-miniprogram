CREATE TABLE workbench_accounts (
  username text PRIMARY KEY CHECK(username ~ '^[a-z0-9_.-]{1,64}$'),
  role_id text NOT NULL UNIQUE REFERENCES user_roles(id),
  salt bytea NOT NULL CHECK(octet_length(salt)=16),
  verifier bytea NOT NULL CHECK(octet_length(verifier)=32),
  active boolean NOT NULL DEFAULT true,
  failures integer NOT NULL DEFAULT 0 CHECK(failures>=0),
  blocked_until timestamptz,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
