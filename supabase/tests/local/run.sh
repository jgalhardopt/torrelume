#!/usr/bin/env bash
#
# Runs every migration and the pgTAP suite on a throwaway Postgres 17 on this machine. No Docker, no
# Supabase project, no root: `initdb` makes a cluster in a temporary folder and it is deleted at the end.
#
#   bash supabase/tests/local/run.sh                        # everything
#   bash supabase/tests/local/run.sh 040-mandates.test.sql  # migrations, then only this file
#   KEEP=1 bash supabase/tests/local/run.sh                 # leaves the server running, prints how to stop it
#
# Needs the Postgres 17 server programs (`pg_config` on the PATH, or PG_BIN=/path/to/bin). pgTAP comes
# from the installation if it is there; otherwise the pinned release is downloaded once and cached.
#
# What it checks:
#   1. The migrations apply in order, one transaction each, as `postgres` without superuser rights, as on
#      a Supabase cloud project.
#   2. They do so on both kinds of project: with the old default privileges in schema public and without
#      them (new projects since 30 May 2026). Both must end with the same access for the API roles, so a
#      migration that forgets a GRANT fails here.
#   3. The files from 037 on, and the hardening script, can be applied twice.
#   4. The pgTAP suite passes on the hardened database.
#
# What it cannot check: auth, storage, Vault, pg_net and pg_cron are stand-ins (database.sql, cron.sql),
# so nothing about their behaviour, and nothing about Supabase's own supautils rules.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
TESTS=$(cd "$HERE/.." && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
export PGPORT=5432 # names the socket; nothing listens on a port
unset PGHOST PGUSER PGDATABASE PGPASSWORD PGSERVICE
PGTAP_VERSION=1.3.3
PGTAP_SHA256=325ea79d0d2515bce96bce43f6823dcd3effbd6c54cb2a4d6c2384fffa3a14c7

die() {
  echo "local tests: $*" >&2
  exit 1
}

PG_BIN=${PG_BIN:-$(pg_config --bindir 2>/dev/null)} || die "pg_config not found; install Postgres 17 or set PG_BIN"
case "$("$PG_BIN/postgres" --version)" in
  *" 17."*) ;;
  *) die "needs Postgres 17, found: $("$PG_BIN/postgres" --version)" ;;
esac

# The server has no password, so it listens on no network address: only a socket in this folder, which
# mktemp makes readable by you alone. A socket path may have about 103 characters, hence the short name.
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dbt.XXXXXX")
if [ ${#WORK} -gt 80 ]; then
  rmdir "$WORK"
  WORK=$(mktemp -d /tmp/dbt.XXXXXX)
fi
cleanup() {
  if [ -n "${KEEP:-}" ]; then
    echo "server kept: psql -h $WORK -U supabase_admin old_project"
    echo "stop it with: $PG_BIN/pg_ctl -D $WORK/data stop && rm -rf $WORK"
    return
  fi
  [ ! -f "$WORK/data/postmaster.pid" ] || "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

sql() { # sql <role> <database> [psql arguments]
  local role=$1 database=$2
  shift 2
  PGOPTIONS="-c client_min_messages=error" \
    "$PG_BIN/psql" -h "$WORK" -U "$role" -d "$database" -X -q -v ON_ERROR_STOP=1 "$@"
}

# --- pgTAP ---------------------------------------------------------------------------------------------
if [ ! -f "$("$PG_BIN/pg_config" --sharedir)/extension/pgtap.control" ]; then
  CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/pgtap-$PGTAP_VERSION
  if [ ! -f "$CACHE/pgtap.sql" ]; then
    curl -sSfL -o "$WORK/pgtap.tgz" "https://github.com/theory/pgtap/archive/refs/tags/v$PGTAP_VERSION.tar.gz"
    node -e 'const c=require("crypto"),f=require("fs");process.exit(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex")===process.argv[2]?0:1)' \
      "$WORK/pgtap.tgz" "$PGTAP_SHA256" || die "pgTAP $PGTAP_VERSION: checksum differs"
    mkdir -p "$WORK/pgtap" "$CACHE"
    tar -xzf "$WORK/pgtap.tgz" -C "$WORK/pgtap" --strip-components=1
    make -s -C "$WORK/pgtap" sql/pgtap.sql PG_CONFIG="$PG_BIN/pg_config" >/dev/null 2>&1
    cp "$WORK/pgtap/sql/pgtap.sql" "$CACHE/pgtap.sql"
  fi
  PGTAP_SQL=$CACHE/pgtap.sql
fi

# --- the cluster ---------------------------------------------------------------------------------------
"$PG_BIN/initdb" -D "$WORK/data" -U supabase_admin -A trust --locale=C -E UTF8 >/dev/null
"$PG_BIN/pg_ctl" -D "$WORK/data" -l "$WORK/log" -w \
  -o "-c listen_addresses='' -c unix_socket_directories='$WORK' -c unix_socket_permissions=0700 -c fsync=off -c wal_level=logical" \
  start >/dev/null
sql supabase_admin postgres -f "$HERE/roles.sql"

migrate() { # migrate <database> [from-version]
  local file
  for file in "$ROOT"/supabase/migrations/*.sql; do
    [[ $(basename "$file") > "${2:-0}" ]] || continue
    sql postgres "$1" -1 -o /dev/null -f "$file" || die "$1: $(basename "$file") failed"
    if [ "$1" = old_project ] && [ -z "${2:-}" ] && [[ $(basename "$file") == 20260919000035_* ]]; then
      sql supabase_admin "$1" -f "$HERE/cron.sql"
    fi
  done
}

for database in old_project new_project; do
  sql supabase_admin postgres -c "create database $database owner postgres"
  sql supabase_admin postgres -c "alter database $database set search_path = \"\$user\", public, extensions"
  sql supabase_admin "$database" -f "$HERE/database.sql"
  if [ "$database" = old_project ]; then
    for kind in tables functions sequences; do
      sql supabase_admin "$database" \
        -c "alter default privileges for role postgres in schema public grant all on $kind to anon, authenticated, service_role"
    done
  fi
  migrate "$database"
  sql supabase_admin "$database" -At -f "$HERE/access.sql" >"$WORK/$database.access"
  echo "ok   migrations: $database"
done
diff "$WORK/old_project.access" "$WORK/new_project.access" ||
  die "the API roles end up with different access (< old project, > new project): a migration relies on default privileges"
echo "ok   both kinds of project end with the same access"

harden() { sql supabase_admin old_project -o /dev/null -f "$ROOT/supabase/hardening/harden-supabase-admin.sql"; }
harden
migrate old_project 20261111000037
harden
echo "ok   migrations from 037 on and the hardening script apply twice"

# --- pgTAP ---------------------------------------------------------------------------------------------
if [ -n "${PGTAP_SQL:-}" ]; then
  sql supabase_admin old_project -o /dev/null -c "create schema tests" -c "set search_path = tests" -f "$PGTAP_SQL"
  grep -v '^create extension if not exists pgtap ' "$TESTS/helpers.psql" >"$WORK/helpers.psql"
else
  cp "$TESTS/helpers.psql" "$WORK/helpers.psql"
fi
sql supabase_admin old_project -o /dev/null -f "$WORK/helpers.psql"

files=("$@")
[ ${#files[@]} -gt 0 ] || files=("$TESTS"/*.test.sql)
failed=0
total=0
for file in "${files[@]}"; do
  [ -f "$file" ] || file=$TESTS/$file
  name=$(basename "$file")
  if ! out=$(sql supabase_admin old_project -At -f "$file" 2>&1); then
    tail -8 <<<"$out"
    echo "FAIL $name: psql error"
    failed=$((failed + 1))
    continue
  fi
  planned=$(grep -E '^1\.\.[0-9]+$' <<<"$out" | head -1 | cut -d. -f3)
  passed=$(grep -cE '^ok [0-9]+' <<<"$out" || true)
  notok=$(grep -cE '^not ok [0-9]+' <<<"$out" || true)
  total=$((total + passed))
  if [ -z "$planned" ] || [ "$notok" -gt 0 ] || [ "$passed" -ne "$planned" ]; then
    grep -E '^(not ok|#)' <<<"$out" | head -40
    echo "FAIL $name: planned ${planned:-?}, passed $passed, failed $notok"
    failed=$((failed + 1))
  else
    echo "ok   $name: $passed/$planned"
  fi
done
[ "$failed" -eq 0 ] || die "$failed of ${#files[@]} file(s) failed, $total assertions passed"
echo "all ${#files[@]} files passed, $total assertions"
