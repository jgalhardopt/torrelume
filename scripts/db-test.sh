#!/usr/bin/env bash
#
# Runs the pgTAP tests on the database of the Supabase CLI, which is Supabase's own Postgres image:
#
#   supabase db start          # an empty database, every migration applied
#   bash scripts/db-test.sh    # the hardening script, then every test
#
# `npm run test:db` needs no Docker and also checks grants on both kinds of project, but replaces
# auth, storage, Vault, pg_net and pg_cron with stand-ins. This one has the real ones. Never point it
# at a database with data: the tests roll back, but the hardening script and the helpers stay.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
TESTS=$ROOT/supabase/tests
CONTAINER=${DB_CONTAINER:-supabase_db_$(sed -n 's/^project_id = "\(.*\)"$/\1/p' "$ROOT/supabase/config.toml")}

# The password is the fixed one of the CLI's local stack.
if [ -n "${DB_TEST_PSQL:-}" ]; then
  read -r -a PSQL <<<"$DB_TEST_PSQL"
else
  PSQL=(docker exec -i -e PGPASSWORD=postgres "$CONTAINER" psql -h 127.0.0.1 -U supabase_admin -d postgres)
fi
sql() { "${PSQL[@]}" -X -q -v ON_ERROR_STOP=1 "$@"; }

sql -o /dev/null <"$ROOT/supabase/hardening/harden-supabase-admin.sql"
sql -o /dev/null <"$TESTS/helpers.psql"

files=("$@")
[ ${#files[@]} -gt 0 ] || files=("$TESTS"/*.test.sql)
failed=0
total=0
for file in "${files[@]}"; do
  [ -f "$file" ] || file=$TESTS/$file
  name=$(basename "$file")
  if ! out=$(sql -At <"$file" 2>&1); then
    tail -20 <<<"$out"
    echo "FAIL $name: psql error"
    failed=$((failed + 1))
    continue
  fi
  planned=$(grep -E '^1\.\.[0-9]+$' <<<"$out" | head -1 | cut -d. -f3)
  passed=$(grep -cE '^ok [0-9]+' <<<"$out" || true)
  bad=$(grep -cE '^not ok [0-9]+' <<<"$out" || true)
  total=$((total + passed))
  if [ -z "$planned" ] || [ "$bad" -gt 0 ] || [ "$passed" -ne "$planned" ]; then
    grep -E '^(not ok|#)' <<<"$out" | head -40 || true
    echo "FAIL $name: planned ${planned:-?}, passed $passed, failed $bad"
    failed=$((failed + 1))
  else
    echo "ok   $name: $passed/$planned"
  fi
done
if [ "$failed" -gt 0 ]; then
  echo "$failed of ${#files[@]} file(s) failed, $total assertions passed"
  exit 1
fi
echo "all ${#files[@]} files passed, $total assertions"
