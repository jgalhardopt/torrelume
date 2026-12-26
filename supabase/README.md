# supabase/

| Path | What |
| --- | --- |
| `migrations/` | the schema, applied in name order. Files are never edited once they are published |
| `config.toml` | the local stack of the Supabase CLI |
| `templates/` | the sign-in email |
| `hardening/` | a script for a database whose superuser you have ([docs/self-hosting.md](../docs/self-hosting.md#database-hardening)) |
| `seed.sql`, `seed-perf.sql` | demo data for development. No install needs it |
| `tests/` | pgTAP tests, and `tests/local/`, which runs everything on a throwaway Postgres |

`npm run setup` applies the migrations and creates what a new install needs ([docs/self-hosting.md](../docs/self-hosting.md)). By hand, for a cloud project:

```bash
PGPASSWORD=… npx supabase@2.121.0 db push --db-url "postgresql://<user>@<host>:5432/postgres"
```

## What setup does in the database

Four things that have no migration, because they differ between installs. Over the API only the service role may call these functions; the SQL editor works too, because it runs as `postgres`, their owner.

```sql
-- the admin: a confirmed account, by address or by id
select public.promote_admin('you@example.com');

-- where new urgent tasks are announced. The secret is the app's SUPABASE_WEBHOOK_SECRET. Another
-- address needs a new secret in the same call; an empty one switches the calls off.
select public.set_atlas_webhook('<secret>', 'https://app.example.com/api/jarvis/monitor');

-- the owner and the assistant
insert into public.agents (slug, name, kind) values ('owner', 'Your name', 'human'), ('atlas', 'Atlas', 'ai')
on conflict (slug) do nothing;
```

The fourth is closing sign-up, which is a setting of the auth server.

To see whether the calls arrive: `select status_code, created, content from net._http_response order by created desc limit 5;`

## Writing a migration

- One new file, `YYYYMMDDNNNNNN_name.sql`. Never change an old one: it has run on other people's databases.
- **Grant explicitly.** Supabase projects created since 30 May 2026 give new tables in `public` no privileges, so a table without `grant … to authenticated, service_role` works on an old project and fails on a new one. New functions are callable by nobody until you grant them.
- Row level security on every table, `set search_path = ''` in every `security definer` function.
- Write it so that it can run twice.
- Add a test, and the types in `src/lib/db/types.ts`.

## Tests

```bash
npm run test:db                                   # everything: about 10 seconds
npm run test:db -- 040-mandates.test.sql          # the migrations, then one file
```

It needs the Postgres 17 programs (`initdb`, `pg_ctl`, `psql`) and nothing else. It applies the migrations as Supabase does, on both kinds of project, compares what the API roles may do, runs the hardening script twice, then the pgTAP files. Auth, storage, Vault, `pg_net` and `pg_cron` are stand-ins, so it proves nothing about those. `tests/local/run.sh` lists what it checks.

## Timed work in the database

Migration `20261226000101` creates `pg_cron` when the platform offers it, and two jobs: `torrelume-archive-daily` (03:15 UTC, archives tasks finished more than 7 days ago) and `torrelume-mandates-expire` (hourly). Without `pg_cron`, `/api/cron/archive` still archives, and mandates still stop working at their end: only their status changes later.

Archiving a task queues its files; `/api/cron/archive` deletes them and stamps `purged_at`. Rows that pile up mean that nobody calls the route:

```sql
select count(*) filter (where purged_at is null) as pending, max(attempts), max(last_error)
  from public.archive_purge_queue;
```
