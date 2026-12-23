#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test "$(id -u)" != 0
bin=$(realpath "${PG_LAB_BIN:?Set PG_LAB_BIN to a local PostgreSQL 17 bin directory}")
unset DATABASE_URL PGHOST PGPASSWORD PGSERVICE PGOPTIONS
d=$(mktemp -d /tmp/receiver-pg.XXXXXXXX)
trap 'if [[ -f "$d/data/postmaster.pid" ]]; then "$bin/pg_ctl" -D "$d/data" -m fast -w stop >/dev/null || exit 1; fi; rm -rf -- "$d"' EXIT
"$bin/initdb" -D "$d/data" -U lab --auth-local=trust --auth-host=reject --no-locale -E UTF8 >/dev/null
"$bin/pg_ctl" -D "$d/data" -l "$d/server.log" -o "-c listen_addresses='' -k $d" -w start || { tail "$d/server.log";exit 1; }
export NODE_ENV=production

node scripts/toomics-actions/recovery.lab.mjs "$d" seed
"$bin/pg_ctl" -D "$d/data" -m fast -w stop
cp -a "$d/data" "$d/backup"
"$bin/pg_ctl" -D "$d/data" -l "$d/server.log" -o "-c listen_addresses='' -k $d" -w start
node scripts/toomics-actions/recovery.lab.mjs "$d" migrate
"$bin/pg_ctl" -D "$d/data" -m fast -w stop
mv "$d/data" "$d/after"
mv "$d/backup" "$d/data"
"$bin/pg_ctl" -D "$d/data" -l "$d/server.log" -o "-c listen_addresses='' -k $d" -w start
node scripts/toomics-actions/recovery.lab.mjs "$d" restore
