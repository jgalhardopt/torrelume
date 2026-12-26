-- docs/dev/cron-routes.md — when each scheduled route was last called.
--
-- The app has no scheduler: something outside it calls the cron routes. Until now the app could not tell
-- whether anything did, so "Schedule send" accepted a message that nobody would ever send. Each route that
-- the interface depends on now writes one row here at every authenticated call, and the interface reads how
-- old it is before it promises anything.
--
--   cron_heartbeats
--     job          the route's last path part ('mail-outbox', 'calendar-remind')
--     last_run_at  when an authenticated call last arrived (also one that found another run working)
--
-- One row per job, updated in place: no history, nothing about what the run did.
--
-- Access: written by the routes (service_role), read by the admin. No function. Idempotent.

create table if not exists public.cron_heartbeats (
  job         text primary key check (job ~ '^[a-z][a-z0-9-]{0,39}$'),
  last_run_at timestamptz not null default now()
);

comment on table public.cron_heartbeats is
  'When each scheduled route was last called. One row per job; admin-read RLS, service-role writes.';

alter table public.cron_heartbeats enable row level security;
revoke all on public.cron_heartbeats from public, anon, authenticated, service_role;
grant select on public.cron_heartbeats to authenticated;
grant select, insert, update on public.cron_heartbeats to service_role;

drop policy if exists admin_read on public.cron_heartbeats;
create policy admin_read on public.cron_heartbeats
  for select to authenticated
  using ((select public.is_admin()));
