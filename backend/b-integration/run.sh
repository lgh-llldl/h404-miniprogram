#!/usr/bin/env bash
# Run from repository root with PostgreSQL 17 tools on PATH.
set -euo pipefail
umask 077
unset DATABASE_URL H404_PG_TEST_DATABASE_URL PGDATABASE PGSERVICE PGOPTIONS
D=$(mktemp -d "$PWD/backend/db/node_modules/b031.XXXXXXXX")
export PGHOST=127.0.0.1 PGPORT=55493 PGUSER=b031_owner
PGPASSWORD=$(openssl rand -hex 24)
TEST_PASS=$(openssl rand -hex 24)
export PGPASSWORD TEST_PASS
initdb -D "$D/data" --encoding=UTF8 --locale=C.UTF-8 --auth=scram-sha-256 --username=b031_owner --pwfile=<(printf '%s\n' "$PGPASSWORD") > "$D/init.log"
pg_ctl -D "$D/data" -l "$D/pg.log" -o "-p 55493 -h 127.0.0.1 -c unix_socket_directories='' -c jit=off" -w start
stop_private_pg() {
  pg_ctl -D "$D/data" -m fast -w stop || return 1
  local status=0
  pg_ctl -D "$D/data" status || status=$?
  test "$status" = 3 || return 1
  # Only the new directory created above, after verified shutdown.
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$D"
}
trap stop_private_pg EXIT
psql -X -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv pw TEST_PASS
CREATE ROLE b031_test LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'pw';
CREATE DATABASE h404_pgtest_b031 TEMPLATE template0;
GRANT CREATE,CONNECT ON DATABASE h404_pgtest_b031 TO b031_test;
SQL
export H404_PG_TEST_DATABASE_URL="postgresql://b031_test:$TEST_PASS@127.0.0.1:55493/h404_pgtest_b031"
unset PGUSER PGPASSWORD PGHOST PGPORT TEST_PASS
export H404_MOCK_HOST=127.0.0.1 H404_PAYMENT_PROVIDER=mock H404_LIVE_PAYMENT_ENABLED=0
node --test backend/b-integration/first-order.test.js
