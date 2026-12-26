-- ADR-0021 D4 (liveness) · docs/01-DATA-MODEL.md §9.14.11
--
-- Sentinel v1, part 1 of 3: one heartbeat row per companion service, each written only by that
-- service's own database role.
--
--   service         written by           through                       read by
--   sentinel        torrelume_sentinel    sentinel_heartbeat(detail)    /api/health (service_role), admin
--   ledger_puller   torrelume_gateway     ledger_heartbeat(detail)      the sentinel (liveness rule), admin
--   reconciler      service_role         reconciler_heartbeat(detail)  the sentinel (liveness + drift), admin
--
-- "Writable only by its own role" is two layers: nobody (not service_role, not the admin's session)
-- holds INSERT/UPDATE/DELETE on the table, and each writer function is granted to exactly one role
-- and hard-codes its own `service` value, so no caller can choose which row it stamps. `beat_at` is
-- always the database's now(): a caller cannot back- or forward-date a heartbeat.
--
-- `detail` is what the service wants the others to see (counts, the gateway's reachability, the
-- reconciler's drift findings, the sentinel's effective caps): a JSON object of at most 16 KB. The
-- ledger puller keeps its pull cursor there; ledger_heartbeat hands the previous detail back so a
-- restarted puller resumes where it stopped instead of skipping or re-reading days.

create table if not exists public.service_heartbeats (
  service    text primary key
    check (service in ('sentinel', 'ledger_puller', 'reconciler')),
  beat_at    timestamptz not null default now(),
  -- The previous beat, so a reader sees the interval without keeping history.
  prev_beat_at timestamptz,
  beats      bigint not null default 1 check (beats >= 1),
  detail     jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detail) = 'object' and octet_length(detail::text) <= 16384)
);

comment on table public.service_heartbeats is
  'One row per companion service (sentinel, ledger_puller, reconciler; ADR-0021 D4). Written only by that service''s own role through its *_heartbeat function; beat_at is always the database clock.';
comment on column public.service_heartbeats.detail is
  'What the service reports (counts, gateway reachability, drift findings, cursor, effective caps). JSON object, ≤ 16 KB.';

-- 1. one writer per row ----------------------------------------------------------------------------
-- Shared body. Not callable by anyone (no grant): the three wrappers below are the only way in.
create or replace function public.service_heartbeat_write(p_service text, p_detail jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_detail jsonb := coalesce(p_detail, '{}'::jsonb);
  v_prev   jsonb;
begin
  if jsonb_typeof(v_detail) <> 'object' then
    raise exception 'heartbeat detail must be a JSON object' using errcode = '22023';
  end if;

  select h.detail into v_prev from public.service_heartbeats h where h.service = p_service for update;

  insert into public.service_heartbeats as h (service, beat_at, prev_beat_at, beats, detail)
  values (p_service, now(), null, 1, v_detail)
  on conflict (service) do update
     set prev_beat_at = h.beat_at,
         beat_at      = now(),
         beats        = h.beats + 1,
         detail       = excluded.detail;

  return coalesce(v_prev, '{}'::jsonb);
end;
$$;

comment on function public.service_heartbeat_write(text, jsonb) is
  'Internal: upserts one service_heartbeats row with beat_at = now() and returns the previous detail. No grants; called only by sentinel_heartbeat, ledger_heartbeat and reconciler_heartbeat.';

create or replace function public.sentinel_heartbeat(p_detail jsonb default '{}'::jsonb)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select public.service_heartbeat_write('sentinel', p_detail);
$$;

create or replace function public.ledger_heartbeat(p_detail jsonb default '{}'::jsonb)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select public.service_heartbeat_write('ledger_puller', p_detail);
$$;

create or replace function public.reconciler_heartbeat(p_detail jsonb default '{}'::jsonb)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select public.service_heartbeat_write('reconciler', p_detail);
$$;

comment on function public.sentinel_heartbeat(jsonb) is
  'torrelume_sentinel only: stamps the sentinel heartbeat (beat_at = now()) and returns the previous detail.';
comment on function public.ledger_heartbeat(jsonb) is
  'torrelume_gateway only (the ledger puller): stamps the ledger_puller heartbeat and returns the previous detail (the puller''s cursor).';
comment on function public.reconciler_heartbeat(jsonb) is
  'service_role only (the app''s /api/cron/gateway-reconcile): stamps the reconciler heartbeat, detail carries gateway reachability and drift findings.';

-- 2. privileges and RLS ----------------------------------------------------------------------------
alter table public.service_heartbeats enable row level security;

revoke all on public.service_heartbeats from public, anon, authenticated, service_role;
grant select on public.service_heartbeats to authenticated, service_role, torrelume_sentinel;

drop policy if exists admin_read on public.service_heartbeats;
create policy admin_read on public.service_heartbeats
  for select to authenticated
  using (public.is_admin());

drop policy if exists sentinel_read on public.service_heartbeats;
create policy sentinel_read on public.service_heartbeats
  for select to torrelume_sentinel
  using (true);

revoke all on function public.service_heartbeat_write(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.sentinel_heartbeat(jsonb)   from public, anon, authenticated, service_role;
revoke all on function public.ledger_heartbeat(jsonb)     from public, anon, authenticated, service_role;
revoke all on function public.reconciler_heartbeat(jsonb) from public, anon, authenticated, service_role;

grant execute on function public.sentinel_heartbeat(jsonb)   to torrelume_sentinel;
grant execute on function public.ledger_heartbeat(jsonb)     to torrelume_gateway;
grant execute on function public.reconciler_heartbeat(jsonb) to service_role;
