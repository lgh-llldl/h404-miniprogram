#!/usr/bin/env bash
# Run from repository root with PostgreSQL 17 tools on PATH.
set -euo pipefail
umask 077
unset DATABASE_URL H404_PG_TEST_DATABASE_URL PGDATABASE PGSERVICE PGOPTIONS
D=$(mktemp -d "$PWD/backend/db/node_modules/b031.XXXXXXXX")
export PGHOST=127.0.0.1 PGPORT=55582 PGUSER=b031_owner
PGPASSWORD=$(openssl rand -hex 24)
TEST_PASS=$(openssl rand -hex 24)
export PGPASSWORD TEST_PASS
extra=''
if [[ ${E10_DRILL:-0} == 1 ]]; then
  export PGPORT=55586
  extra='-c shared_preload_libraries=pg_stat_statements'
fi
initdb -D "$D/data" --encoding=UTF8 --locale=C.UTF-8 --auth=scram-sha-256 --username=b031_owner --pwfile=<(printf '%s\n' "$PGPASSWORD") > "$D/init.log"
pg_ctl -D "$D/data" -l "$D/pg.log" -o "-p $PGPORT -h 127.0.0.1 -c unix_socket_directories='' -c jit=off $extra" -w start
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
if [[ ${E10_DRILL:-0} == 1 ]]; then
  psql -X -v ON_ERROR_STOP=1 -d postgres -c "CREATE DATABASE h404_pgtest_c05 TEMPLATE template0" -c "CREATE DATABASE h404_restore TEMPLATE template0"
  psql -X -v ON_ERROR_STOP=1 -d h404_pgtest_c05 -c "GRANT CREATE ON SCHEMA public TO b031_test; CREATE EXTENSION pg_stat_statements; GRANT EXECUTE ON FUNCTION pg_stat_statements_reset(oid,oid,bigint,boolean) TO b031_test; GRANT pg_read_all_stats TO b031_test"
  (
    export DATABASE_URL="postgresql://b031_test:$TEST_PASS@127.0.0.1:$PGPORT/h404_pgtest_c05"
    export H404_PG_TEST_DATABASE_URL="$DATABASE_URL" H404_MOCK_HOST=127.0.0.1 H404_PAYMENT_PROVIDER=mock H404_LIVE_PAYMENT_ENABLED=0
    unset PGUSER PGPASSWORD PGHOST PGPORT TEST_PASS
    if [[ ${E11_CAPACITY:-0} == 1 ]]; then
      node backend/db/checks/c05_load.js --label e11 --pgdata "$D/data" --levels daily,mid,peak,burst --duration 30 --concurrency 64 --out "$D/perf.json"
    else
    node backend/db/checks/c05_load.js --pgdata "$D/data" --levels daily --duration 10 --concurrency 12 --out "$D/perf.json"
    fi
  )
  pg_dump -Fc -d h404_pgtest_c05 -f "$D/test.dump"
  sha256sum "$D/test.dump"
  pg_restore -e -d h404_restore "$D/test.dump"
  for db in h404_pgtest_c05 h404_restore; do
    for table in orders order_items payments refunds settlement_entries delivery_tasks delivery_proofs customer_messages; do
      digest=$(psql -XAt -v ON_ERROR_STOP=1 -d "$db" -c "SELECT to_jsonb(t) FROM $table t ORDER BY id" | sha256sum | cut -d' ' -f1)
      printf 'TABLE_SHA256 %s %s %s\n' "$db" "$table" "$digest"
      printf '%s\n' "$digest" >> "$D/$db.digest"
    done
  done
  cmp "$D/h404_pgtest_c05.digest" "$D/h404_restore.digest"
  psql -X -v ON_ERROR_STOP=1 -v cutoff=now -d h404_restore -f backend/deploy/proof_inventory.sql
  echo 'RESTORE_MATCH 8 tables'
  exit 0
fi
if [[ ${E01_FULL:-0} == 1 ]]; then
  for id in c02 c04 c07 d01 d02 d03 d04; do
    psql -X -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE h404_pgtest_$id TEMPLATE template0" -c "GRANT CREATE,CONNECT ON DATABASE h404_pgtest_$id TO b031_test"
  done
fi
export H404_PG_TEST_DATABASE_URL="postgresql://b031_test:$TEST_PASS@127.0.0.1:55582/h404_pgtest_b031"
unset PGUSER PGPASSWORD PGHOST PGPORT TEST_PASS
export H404_MOCK_HOST=127.0.0.1 H404_PAYMENT_PROVIDER=mock H404_LIVE_PAYMENT_ENABLED=0
if [[ ${1:-} == --phone-test && ${E01_FULL:-0} != 1 ]]; then
  node --test scripts/phone-pg.test.js
elif [[ ${E01_FULL:-0} == 1 ]]; then
  node backend/db/checks/validate_migration.js
  node --test --test-concurrency=4 backend/db/tests/*.test.js
  for suite in backend/b-integration/*.test.js; do
    id=$(basename "$suite" | cut -c1-3)
    case "$id" in c02|c04|c07|d01|d02|d03|d04) db=$id;; *) db=b031;; esac
    H404_PG_TEST_DATABASE_URL="${H404_PG_TEST_DATABASE_URL%_*}_$db" node --test "$suite"
  done
else
  node --test backend/b-integration/first-order.test.js
fi
