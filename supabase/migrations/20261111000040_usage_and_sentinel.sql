-- ADR-0021 D2, D2b, D4, D5 · docs/01-DATA-MODEL.md §9.14.4
--
-- Agent workspace, part 4 of 6: the usage ledger (what was spent or used) and the sentinel's events.
--
-- usage_ledger — one row per model call (from the gateway) or per meter sample: Claude Code
-- status-line windows and OpenTelemetry, provider reports (DeepSeek balance, OpenRouter key
-- usage). Two meters (D2b): `api` carries € (`cost_eur`) and is what budgets and the monthly cap sum;
-- `subscription` carries tokens and the 5-hour / 7-day window shares, never €. `external_id` dedupes
-- re-sent samples per source: the gateway's ledger is pulled from Bifrost's /api/logs every minute,
-- so a re-pull must be a no-op. Written only through record_usage (042, gateway and sentinel roles).
--
-- sentinel_events — one row per rule that fired (D4), with what the sentinel did about it and when
-- the owner was told (D5). The sentinel inserts; the owner resolves (`resolved_at`); nobody deletes.

-- 1. usage_ledger ---------------------------------------------------------------------------------------
create table if not exists public.usage_ledger (
  id             bigint generated always as identity primary key,
  occurred_at    timestamptz not null default now(),
  recorded_at    timestamptz not null default now(),
  -- Restrict: mandates are never deleted, and a ledger row must keep pointing at the one it billed.
  mandate_id     uuid references public.mandates(id) on delete restrict,
  agent_id       uuid references public.agents(id) on delete set null,
  project_id     uuid references public.projects(id) on delete set null,
  meter          public.usage_meter not null,
  provider       text not null check (provider ~ '^[a-z][a-z0-9_-]{1,39}$'),
  model          text check (model is null or model ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$'),
  input_tokens   bigint not null default 0 check (input_tokens >= 0),
  output_tokens  bigint not null default 0 check (output_tokens >= 0),
  cached_tokens  bigint not null default 0 check (cached_tokens >= 0),
  -- 8 decimals: a cheap DeepSeek or Gemini call costs fractions of a cent and must not round to 0.
  cost_eur       numeric(14, 8) not null default 0 check (cost_eur >= 0 and cost_eur <> 'NaN'::numeric),
  latency_ms     integer check (latency_ms is null or latency_ms >= 0),
  outcome        public.usage_outcome not null default 'ok',
  -- Subscription window samples (Claude Code status line: rate_limits.five_hour / seven_day).
  five_hour_pct  numeric(5, 2) check (five_hour_pct is null or (five_hour_pct >= 0 and five_hour_pct <= 100 and five_hour_pct <> 'NaN'::numeric)),
  seven_day_pct  numeric(5, 2) check (seven_day_pct is null or (seven_day_pct >= 0 and seven_day_pct <= 100 and seven_day_pct <> 'NaN'::numeric)),
  resets_at      timestamptz,
  source         public.usage_source not null,
  external_id    text check (external_id is null or char_length(external_id) between 1 and 200),
  -- D2b: money is only spent on API supply.
  constraint usage_ledger_subscription_has_no_cost check (meter = 'api' or cost_eur = 0),
  constraint usage_ledger_windows_are_subscription check (
    meter = 'subscription' or (five_hour_pct is null and seven_day_pct is null and resets_at is null)
  ),
  constraint usage_ledger_not_in_future check (occurred_at <= recorded_at + interval '5 minutes')
);

comment on table public.usage_ledger is
  'One row per model call or meter sample. meter api carries cost_eur (what budgets sum); meter subscription carries tokens and window shares, never €. Written only by record_usage(). See ADR-0021 D2, D2b.';
comment on column public.usage_ledger.external_id is
  'Sender''s id for the call or sample; unique per source, so a re-sent row is recorded once.';

-- Per-mandate day/month sums (mandate_spend, the gateway budget check, the sentinel's 50/80/100 %):
-- the INCLUDE makes them index-only scans.
create index if not exists usage_ledger_mandate_spend_idx
  on public.usage_ledger (mandate_id, occurred_at) include (cost_eur) where meter = 'api';
-- Overall and per-provider sums (the monthly cap, the provider cross-check).
create index if not exists usage_ledger_occurred_idx on public.usage_ledger (occurred_at);
-- Latest window sample per mandate (the 70 % / 80 % subscription rule).
create index if not exists usage_ledger_subscription_idx
  on public.usage_ledger (mandate_id, occurred_at desc) where meter = 'subscription';
create unique index if not exists usage_ledger_dedupe_idx
  on public.usage_ledger (source, external_id) where external_id is not null;

-- 2. sentinel_events --------------------------------------------------------------------------------------
create table if not exists public.sentinel_events (
  id                 bigint generated always as identity primary key,
  created_at         timestamptz not null default now(),
  -- Dotted rule id: `spend.mandate.day_80`, `runaway.task_loop`, `mandate.out_of_scope`.
  rule               text not null
    check (char_length(rule) <= 64 and rule ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),
  severity           public.sentinel_severity not null,
  subject_mandate_id uuid references public.mandates(id) on delete restrict,
  subject_agent_id   uuid references public.agents(id) on delete set null,
  subject_project_id uuid references public.projects(id) on delete set null,
  detail             jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detail) = 'object' and octet_length(detail::text) <= 16384),
  action_taken       public.sentinel_action not null default 'none',
  notified_at        timestamptz,
  resolved_at        timestamptz,
  constraint sentinel_events_notified_after check (notified_at is null or notified_at >= created_at),
  constraint sentinel_events_resolved_after check (resolved_at is null or resolved_at >= created_at)
);

comment on table public.sentinel_events is
  'One row per sentinel rule that fired: severity, subject, detail, what it did (action_taken) and when the owner was told. Inserted by torrelume_sentinel; the owner sets resolved_at. See ADR-0021 D4, D5.';

create index if not exists sentinel_events_created_idx on public.sentinel_events (created_at desc);
create index if not exists sentinel_events_open_idx
  on public.sentinel_events (severity, created_at desc) where resolved_at is null;
create index if not exists sentinel_events_mandate_idx
  on public.sentinel_events (subject_mandate_id, created_at desc) where subject_mandate_id is not null;

-- 3. RLS and grants ----------------------------------------------------------------------------------------
alter table public.usage_ledger    enable row level security;
alter table public.sentinel_events enable row level security;

revoke all on public.usage_ledger    from public, anon, authenticated, service_role;
revoke all on public.sentinel_events from public, anon, authenticated, service_role;
revoke all on sequence public.usage_ledger_id_seq    from public, anon, authenticated, service_role;
revoke all on sequence public.sentinel_events_id_seq from public, anon, authenticated, service_role;

-- Readers. Nobody but record_usage() writes the ledger.
grant select on public.usage_ledger to authenticated, service_role, torrelume_sentinel;

-- The sentinel inserts events (never resolved_at: that is the owner's) and reads them back for its own
-- dedupe and the ≤ 6 alerts a day of D5. The owner reads them and marks them resolved, nothing else.
grant select on public.sentinel_events to authenticated, service_role, torrelume_sentinel;
grant insert (rule, severity, subject_mandate_id, subject_agent_id, subject_project_id,
              detail, action_taken, notified_at)
  on public.sentinel_events to torrelume_sentinel;
grant update (resolved_at) on public.sentinel_events to authenticated;

drop policy if exists admin_all on public.usage_ledger;
create policy admin_all on public.usage_ledger
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists sentinel_read on public.usage_ledger;
create policy sentinel_read on public.usage_ledger
  for select to torrelume_sentinel
  using (true);

drop policy if exists admin_all on public.sentinel_events;
create policy admin_all on public.sentinel_events
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists sentinel_read on public.sentinel_events;
create policy sentinel_read on public.sentinel_events
  for select to torrelume_sentinel
  using (true);

drop policy if exists sentinel_insert on public.sentinel_events;
create policy sentinel_insert on public.sentinel_events
  for insert to torrelume_sentinel
  with check (resolved_at is null);
