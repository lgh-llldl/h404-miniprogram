#!/bin/bash
# Standalone ephemeral A11 TEST clone only. No access to an existing cluster.
set -euo pipefail
umask 077
unset DATABASE_URL H404_PG_TEST_DATABASE_URL PGDATABASE PGSERVICE PGOPTIONS
D=$(mktemp -d "$PWD/../e11-test.XXXXXXXX")
export PGHOST=127.0.0.1 PGPORT=5441 PGUSER=e11_owner
export PGPASSWORD=$(openssl rand -hex 24)
export TEST_PASS=$(openssl rand -hex 24)
initdb -D "$D/data" --encoding=UTF8 --locale=C.UTF-8 --auth=scram-sha-256 --username=e11_owner --pwfile=<(printf '%s\n' "$PGPASSWORD") >"$D/init.log"
pg_ctl -D "$D/data" -l "$D/pg.log" -o "-p 5441 -h 127.0.0.1 -c unix_socket_directories='' -c jit=off" -w start
cleanup(){
  pg_ctl -D "$D/data" -m fast -w stop || return 1
  local status=0
  pg_ctl -D "$D/data" status || status=$?
  test "$status" = 3 || return 1
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$D"
}
trap cleanup EXIT
psql -X -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv pw TEST_PASS
CREATE ROLE h404_a11 LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'pw';
CREATE DATABASE h404_test_a11 OWNER h404_a11 TEMPLATE template0;
CREATE DATABASE e11_restore OWNER h404_a11 TEMPLATE template0;
SQL
mkdir "$D/backup"
(
  set -a
  source backend/deploy/env/test.env.example
  set +a
  export DATABASE_URL="${DATABASE_URL/REPLACE_ME/$TEST_PASS}"
  unset PGUSER PGPASSWORD PGHOST PGPORT TEST_PASS
  node - <<'JS'
const pool=require("./backend/db/pool").createPool();
const {migrateTest}=require("./backend/deploy/deploy");
(async()=>{try{for(let i=0;i<2;i++) console.log("ready migrations",(await migrateTest(pool)).length);}finally{await pool.end();}})();
JS
  export A11_LIVE_E2E=1 A11_LOG="$D/api.log"
  node --test --test-name-pattern="A11 本机专库" backend/db/tests/a11_deploy.test.js
  if grep -Eqi 'Bearer |postgres(ql)?://|BEGIN .*PRIVATE KEY|password|dataBase64' "$A11_LOG"; then exit 1; fi
  echo "log scan clean $(wc -l < "$A11_LOG") lines"
  mkdir "$D/baseline"
  git archive 9aa10b46889de5ae79dd1216f9e7b6654e5d36c0 backend data pages/store/catalog.js docs/contracts | tar xf - -C "$D/baseline"
  for module in db mock; do
    cmp backend/$module/package-lock.json "$D/baseline/backend/$module/package-lock.json"
    ln -s "$PWD/backend/$module/node_modules" "$D/baseline/backend/$module/node_modules"
  done
  node scripts/e11-rollback.js "$D/baseline"
  node backend/deploy/backup.js "$D/backup" >/dev/null
)
dump=$(find "$D/backup" -name '*.dump' -type f)
# Offline TEST trust anchor only. Private key removed before restore.
openssl genpkey -algorithm ED25519 -out "$D/key"
openssl pkey -in "$D/key" -pubout -out "$D/public"
openssl pkeyutl -sign -rawin -inkey "$D/key" -in "$dump.sha256" -out "$D/signature"
unlink "$D/key"
verify(){ openssl pkeyutl -verify -rawin -pubin -inkey "$D/public" -sigfile "$D/signature" -in "$1"; }
cp "$dump.sha256" "$D/altered"
echo changed >>"$D/altered"
if verify "$D/altered"; then exit 1; fi
verify "$dump.sha256"
(cd "$D/backup"; sha256sum --quiet -c "$dump.sha256")
pg_restore -e -d e11_restore "$dump"
for db in h404_test_a11 e11_restore; do
  for table in orders order_items payments refunds settlement_entries delivery_tasks delivery_proofs customer_messages; do
    psql -XAt -v ON_ERROR_STOP=1 -d "$db" -c "SELECT to_jsonb(t) FROM $table t ORDER BY id" | sha256sum | cut -d' ' -f1 >> "$D/$db.digest"
  done
done
cmp "$D/h404_test_a11.digest" "$D/e11_restore.digest"
echo "signed backup restore match 8 tables"
