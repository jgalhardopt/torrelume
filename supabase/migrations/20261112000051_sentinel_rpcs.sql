-- ADR-0021 D2, D4, D5 · docs/01-DATA-MODEL.md §9.14.11
--
-- Sentinel v1, part 2 of 3: what the sentinel, the ledger puller and the owner's kill switch may do,
-- beyond the two levers of 042 (sentinel_pause_mandate / sentinel_revoke_mandate).
--
--   function                     who may call it              what it does
--   sentinel_mark_notified       torrelume_sentinel            sets notified_at on one event, nothing else
--   gateway_key_context          torrelume_gateway             gateway key id → {mandate_id, meter}
--   kill_switch                  authenticated (is_admin)     pauses every active mandate, one critical event
--   record_usage (redefined)     torrelume_gateway only        the sentinel loses EXECUTE and its source branch
--   ledger_spend_since           service_role                 € recorded for a mandate since an instant
--
-- None of them can create, widen or re-activate a mandate. kill_switch only ever moves
-- `active → paused`; undo is per mandate, by the owner, in the admin session (ADR-0021 D4).
--
-- Plus one index: the sentinel's dedupe key (`detail->>'dedupe'`) is unique, so two sentinel ticks
-- (or two sentinels, after a botched restart) can never record the same finding twice, and an
-- event flood is bounded by the number of distinct keys the rules can produce.

-- 1. dedupe ------------------------------------------------------------------------------------------
create unique index if not exists sentinel_events_dedupe_idx
  on public.sentinel_events ((detail ->> 'dedupe'))
  where detail ? 'dedupe';

comment on index public.sentinel_events_dedupe_idx is
  'One event per sentinel finding: the rule writes a dedupe key (rule + subject + window) into detail.dedupe; a second insert with the same key is a no-op (ON CONFLICT DO NOTHING).';

-- The unpriced-model rule reads api rows at €0 by when they were recorded (a puller catching up
-- after an outage records old calls late, and they must still be seen). Partial: only €0 rows.
create index if not exists usage_ledger_unpriced_idx
  on public.usage_ledger (recorded_at)
  where meter = 'api' and cost_eur = 0;

-- Pending immediate alerts (D5): critical, not yet told, not resolved.
create index if not exists sentinel_events_unnotified_idx
  on public.sentinel_events (created_at)
  where severity = 'critical' and notified_at is null and resolved_at is null;

-- 2. sentinel_mark_notified ---------------------------------------------------------------------------
-- The sentinel holds INSERT on sentinel_events and no UPDATE at all; this is its only way to change a
-- row, and it can change exactly one column, once. Returns true when it stamped the row, false when
-- the event does not exist or was already stamped (a repeated call never moves the timestamp).
create or replace function public.sentinel_mark_notified(p_event_id bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  update public.sentinel_events
     set notified_at = now()
   where id = p_event_id
     and notified_at is null
  returning id into v_id;
  return v_id is not null;
end;
$$;

comment on function public.sentinel_mark_notified(bigint) is
  'torrelume_sentinel only: sets sentinel_events.notified_at = now() on one event that has none (ADR-0021 D5). Returns true when it did. Touches no other column.';

-- 3. gateway_key_context -------------------------------------------------------------------------------
-- The ledger puller (torrelume_gateway) reads Bifrost's per-call log, where a call names its virtual key
-- by id. The mandate that holds that id (mandates.gateway_key_id, set by torrelume when it minted the
-- key) decides which mandate the call is billed to and on which meter. The puller cannot read
-- mandates; this answers exactly that one question for one key id it already has.
create or replace function public.gateway_key_context(p_gateway_key_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('mandate_id', m.id, 'meter', m.meter)
    from public.mandates m
   where p_gateway_key_id is not null
     and m.gateway_key_id = p_gateway_key_id;
$$;

comment on function public.gateway_key_context(text) is
  'torrelume_gateway only (the ledger puller): {mandate_id, meter} of the mandate holding this gateway virtual-key id, or null.';

-- 4. kill_switch ----------------------------------------------------------------------------------------
-- "Stop everything" (ADR-0021 D4): every active mandate → paused with reason `kill_switch`, one critical
-- sentinel event (D5 reason 1, so the sentinel tells the owner at once), one audit row. Each pause is also
-- audited by the mandates trigger as the owner. The mandates' torrelume keys stop working at once:
-- mandate_authorize refuses a paused mandate. What follows outside the database: the reconciler
-- (/api/cron/gateway-reconcile, every minute) disables the paused mandates' gateway keys. An agent process
-- that is already running is not stopped from here; that is done on the machine it runs on.
--
-- Every active mandate, the subscription ones and the owner's own sessions included: the switch is meant to
-- stop everything, and resuming is one click per mandate.
create or replace function public.kill_switch(p_reason text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), 'sem motivo'), 300);
  v_ids    uuid[];
  v_event  bigint;
begin
  if not public.is_admin() then
    raise exception 'kill_switch: an admin session is required' using errcode = '42501';
  end if;

  with paused as (
    update public.mandates
       set status = 'paused', paused_reason = 'kill_switch'
     where status = 'active'
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_ids from paused;

  insert into public.sentinel_events (rule, severity, detail, action_taken)
  values ('kill_switch', 'critical',
          jsonb_build_object(
            'summary', format('Kill switch: %s mandato(s) pausado(s). Motivo: %s', cardinality(v_ids), v_reason),
            'reason', v_reason,
            'paused', cardinality(v_ids),
            'mandate_ids', to_jsonb(v_ids[1:200])),
          'kill_switch')
  returning id into v_event;

  insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
  values ('owner', 'kill_switch', 'sentinel_event:' || v_event, 'allowed', v_reason,
          jsonb_build_object('paused', cardinality(v_ids), 'event_id', v_event));

  return jsonb_build_object('paused', cardinality(v_ids), 'mandate_ids', to_jsonb(v_ids),
                            'event_id', v_event);
end;
$$;

comment on function public.kill_switch(text) is
  'Admin only (is_admin()), "Stop everything" (ADR-0021 D4): pauses every active mandate with paused_reason kill_switch, writes one critical sentinel event (action kill_switch) and one audit row; returns {paused, mandate_ids, event_id}. Never activates anything.';

-- 5. record_usage: the gateway's alone ------------------------------------------------------------
-- 042 let torrelume_sentinel write the otel / claude_statusline / provider_report sources through
-- record_usage. The sentinel never writes the ledger (it reads it and judges it), so a compromised
-- sentinel must not be able to forge or pre-claim spend rows: EXECUTE is revoked and the session
-- branch for it is dropped. Same signature, body otherwise identical to 042; grants are kept by
-- `create or replace`. Claude Code samples get their own definer RPC in 061.
create or replace function public.record_usage(
  p_source        public.usage_source,
  p_meter         public.usage_meter,
  p_provider      text,
  p_mandate_id    uuid default null,
  p_agent_id      uuid default null,
  p_project_id    uuid default null,
  p_model         text default null,
  p_input_tokens  bigint default 0,
  p_output_tokens bigint default 0,
  p_cached_tokens bigint default 0,
  p_cost_eur      numeric default 0,
  p_latency_ms    integer default null,
  p_outcome       public.usage_outcome default 'ok',
  p_five_hour_pct numeric default null,
  p_seven_day_pct numeric default null,
  p_resets_at     timestamptz default null,
  p_external_id   text default null,
  p_occurred_at   timestamptz default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m        public.mandates%rowtype;
  v_agent  uuid := p_agent_id;
  v_at     timestamptz := coalesce(p_occurred_at, now());
  v_cost   numeric := coalesce(p_cost_eur, 0);
  v_id     bigint;
  v_row    public.usage_ledger%rowtype;
begin
  if p_source is null or p_meter is null then
    raise exception 'record_usage: source and meter are required' using errcode = '22023';
  end if;
  -- Only the ledger puller writes here. The sentinel never did (EXECUTE revoked below);
  -- Claude Code samples (claude_statusline) get their own definer RPC in 061.
  if not (session_user = 'torrelume_gateway' and p_source = 'gateway') then
    raise exception 'record_usage: session % may not write source %', session_user, p_source
      using errcode = '42501';
  end if;

  if v_cost = 'NaN'::numeric or p_five_hour_pct = 'NaN'::numeric or p_seven_day_pct = 'NaN'::numeric then
    raise exception 'record_usage: NaN is not a number' using errcode = '22023';
  end if;
  if v_at < now() - interval '35 days' or v_at > now() + interval '5 minutes' then
    raise exception 'record_usage: occurred_at % is outside [now - 35 days, now + 5 minutes]', v_at
      using errcode = '22023';
  end if;

  -- Every gateway call is made under a mandate.
  if p_source = 'gateway' and p_mandate_id is null then
    raise exception 'record_usage: a gateway row needs its mandate' using errcode = '22023';
  end if;

  if p_mandate_id is not null then
    select * into m from public.mandates where id = p_mandate_id;
    if not found then
      raise exception 'record_usage: unknown mandate %', p_mandate_id using errcode = '23503';
    end if;
    if p_agent_id is not null and p_agent_id <> m.agent_id then
      raise exception 'record_usage: agent % does not hold mandate %', p_agent_id, p_mandate_id
        using errcode = '22023';
    end if;
    v_agent := m.agent_id;
    if p_meter <> m.meter then
      raise exception 'record_usage: mandate % is on the % meter, not %', p_mandate_id, m.meter, p_meter
        using errcode = '22023';
    end if;
    if p_project_id is not null and not (p_project_id = any (m.project_ids)) then
      raise exception 'record_usage: project % is outside mandate %', p_project_id, p_mandate_id
        using errcode = '22023';
    end if;
  end if;

  insert into public.usage_ledger (
    occurred_at, mandate_id, agent_id, project_id, meter, provider, model,
    input_tokens, output_tokens, cached_tokens, cost_eur, latency_ms, outcome,
    five_hour_pct, seven_day_pct, resets_at, source, external_id
  ) values (
    v_at, p_mandate_id, v_agent, p_project_id, p_meter, p_provider, p_model,
    coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0), coalesce(p_cached_tokens, 0),
    v_cost, p_latency_ms, coalesce(p_outcome, 'ok'),
    p_five_hour_pct, p_seven_day_pct, p_resets_at, p_source, p_external_id
  )
  on conflict (source, external_id) where external_id is not null do nothing
  returning id into v_id;

  if v_id is not null then
    return jsonb_build_object('id', v_id, 'duplicate', false);
  end if;

  -- Same (source, external_id): a re-pull of the same row is fine, a different row is not.
  select * into v_row from public.usage_ledger u
   where u.source = p_source and u.external_id = p_external_id;
  if v_row.mandate_id is distinct from p_mandate_id
     or v_row.agent_id is distinct from v_agent
     or v_row.project_id is distinct from p_project_id
     or v_row.meter is distinct from p_meter
     or v_row.provider is distinct from p_provider
     or v_row.model is distinct from p_model
     or v_row.input_tokens <> coalesce(p_input_tokens, 0)
     or v_row.output_tokens <> coalesce(p_output_tokens, 0)
     or v_row.cached_tokens <> coalesce(p_cached_tokens, 0)
     or v_row.cost_eur <> v_cost
     or v_row.outcome is distinct from coalesce(p_outcome, 'ok') then
    raise exception 'record_usage: % % is already recorded with different content (row %)',
      p_source, p_external_id, v_row.id using errcode = '23505';
  end if;
  return jsonb_build_object('id', v_row.id, 'duplicate', true);
end;
$$;

revoke execute on function public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)
  from torrelume_sentinel;

-- 6. ledger_spend_since (the reconciler's ledger-gap check) ------------------------------------------------
-- € on the api meter recorded for one mandate since an instant: the reconciler compares it with what
-- the gateway counted against the mandate's key budget since that budget's own last reset, so the
-- two sums cover exactly the same period whatever the gateway's reset clock is.
create or replace function public.ledger_spend_since(p_mandate_id uuid, p_since timestamptz)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sum numeric;
begin
  if p_mandate_id is null or p_since is null then
    raise exception 'ledger_spend_since: mandate and since are required' using errcode = '22023';
  end if;
  select coalesce(sum(u.cost_eur), 0)::numeric(14, 8) into v_sum
    from public.usage_ledger u
   where u.mandate_id = p_mandate_id and u.meter = 'api' and u.occurred_at >= p_since;
  return v_sum;
end;
$$;

comment on function public.ledger_spend_since(uuid, timestamptz) is
  'service_role only (the gateway reconciler): € on the api meter for one mandate since an instant (the gateway budget''s last reset).';

-- 7. grants ---------------------------------------------------------------------------------------------
revoke all on function public.sentinel_mark_notified(bigint) from public, anon, authenticated, service_role;
revoke all on function public.gateway_key_context(text)      from public, anon, authenticated, service_role;
revoke all on function public.kill_switch(text)              from public, anon, authenticated, service_role;
revoke all on function public.ledger_spend_since(uuid, timestamptz) from public, anon, authenticated, service_role;

grant execute on function public.sentinel_mark_notified(bigint) to torrelume_sentinel;
grant execute on function public.gateway_key_context(text)      to torrelume_gateway;
grant execute on function public.kill_switch(text)              to authenticated;
grant execute on function public.ledger_spend_since(uuid, timestamptz) to service_role;
