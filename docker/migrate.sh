#!/bin/sh
# Applies supabase/migrations/*.sql to the stack's database: in name order, each in one transaction with
# its own record, as `postgres`. Then the hardening script, as supabase_admin. Runs at every
# `docker compose up`; what is recorded is skipped, so after an upgrade only new files run.
#
# The record is the table the Supabase CLI uses, so `supabase db push` agrees with it.
set -eu

export PGHOST=db PGPORT=5432 PGDATABASE=postgres PGPASSWORD="$POSTGRES_PASSWORD"
export PGOPTIONS="-c client_min_messages=error"

sql() {
  role=$1
  shift
  psql -X -q -v ON_ERROR_STOP=1 -U "$role" "$@"
}

# The storage service creates its tables when it starts. Without them the bucket parts of the migrations
# would be skipped and still be recorded.
if [ "$(sql postgres -At -c "select to_regclass('storage.buckets') is not null and to_regclass('auth.users') is not null")" != t ]; then
  echo "migrate: the auth or storage tables do not exist yet" >&2
  exit 1
fi

sql postgres -c "create schema if not exists supabase_migrations" \
  -c "create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text)"

applied=0
for file in /supabase/migrations/*.sql; do
  base=$(basename "$file" .sql)
  version=${base%%_*}
  name=${base#*_}
  case "$version$name" in
    *[!a-z0-9_]*)
      echo "migrate: unexpected file name $base" >&2
      exit 1
      ;;
  esac
  known=$(sql postgres -At -c "select count(*) from supabase_migrations.schema_migrations where version = '$version'")
  [ "$known" = 0 ] || continue
  sql postgres -1 -o /dev/null -f "$file" \
    -c "insert into supabase_migrations.schema_migrations (version, name) values ('$version', '$name')" || {
    echo "migrate: $base failed; nothing of it was kept" >&2
    exit 1
  }
  applied=$((applied + 1))
done
echo "migrate: $applied new, $(sql postgres -At -c "select count(*) from supabase_migrations.schema_migrations") in all"

if [ "${DB_HARDENING:-on}" = off ]; then
  echo "migrate: hardening skipped (DB_HARDENING=off)"
else
  sql supabase_admin -o /dev/null -f /supabase/hardening/harden-supabase-admin.sql
  echo "migrate: hardening $(sql supabase_admin -At -c "select torrelume_guard.check_hardening()")"
fi

# PostgREST started before the tables existed.
sql postgres -c "notify pgrst, 'reload schema'"
