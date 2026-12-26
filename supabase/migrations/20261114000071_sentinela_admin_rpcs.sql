-- The database side of the Sentinel page: the owner's two levers that the sentinel never has, and the
-- page's one read.
-- ADR-0021 D4/D5 · docs/01-DATA-MODEL.md §9.14.13
--
--   mandate_resume(mandate, note?)        authenticated (is_admin)   paused → active, audited
--   sentinel_event_resolve(event, note?)  authenticated (is_admin)   sets resolved_at once, audited
--   sentinela_overview(now?)              service_role               spend today/month (UTC), per-
--                                                                    mandate spend, the latest
--                                                                    subscription sample, the heartbeats
--
-- **Resuming is the owner's alone** (ADR-0021 D4: the sentinel can pause and revoke, never grant). The
-- sentinel role gets no EXECUTE here, and neither does service_role: the call runs on the owner's own
-- cookie session (src/actions/mandates.ts), so `is_admin()` is the real gate and the audit actor is
-- `owner`. Re-enabling the mandate's gateway key is the app's step after this returns (the reconciler
-- only takes access away).
--
-- Refusals of a state check (unknown, revoked, expired, inactive agent, a note too long) are
-- *returned* as {"ok": false, "reason": …} with a `refused` audit row, the same rule as
-- agent_set_phase: an exception would roll the audit row back. A non-admin caller is raised (42501)
-- like mint_mandate_key and kill_switch; the app never sends one.
--
-- Both writers are on the function allowlist of supabase/hardening/harden-supabase-admin.sql for
-- authenticated; without that, its repair would revoke the grants made here.
-- Marking an event resolved directly (040's column grant `update (resolved_at)`) still works for the
-- admin session; the page uses the RPC so every resolve is audited.

-- 1. mandate_resume ----------------------------------------------------------------------------------
create or replace function public.mandate_resume(
  p_mandate_id uuid,
  p_note       text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m        public.mandates%rowtype;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_reason text;
  v_active boolean;
  v_was    text;
begin
  if not public.is_admin() then
    raise exception 'mandate_resume: an admin session is required' using errcode = '42501';
  end if;

  if v_note is not null and char_length(v_note) > 500 then
    v_reason := 'invalid_note';
  else
    select * into m from public.mandates where id = p_mandate_id for update;
    if not found then
      v_reason := 'not_found';
    elsif m.status = 'active' then
      return jsonb_build_object('ok', true, 'changed', false, 'mandate_id', m.id, 'status', m.status,
                                'meter', m.meter, 'gateway_key_id', m.gateway_key_id,
                                'expires_at', m.expires_at);
    elsif m.status = 'revoked' then
      v_reason := 'mandate_revoked';
    elsif m.status = 'expired' or m.expires_at <= now() then
      -- Extend the expiry first (an active mandate must expire in the future, 039).
      v_reason := 'mandate_expired';
    else
      select a.active into v_active from public.agents a where a.id = m.agent_id;
      if not coalesce(v_active, false) then
        v_reason := 'agent_inactive';
      end if;
    end if;
  end if;

  if v_reason is not null then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'mandate.resume', 'mandate:' || coalesce(p_mandate_id::text, 'null'), 'refused', v_reason,
            jsonb_build_object('mandate_id', p_mandate_id, 'note', left(v_note, 500)));
    return jsonb_build_object('ok', false, 'reason', v_reason, 'mandate_id', p_mandate_id);
  end if;

  v_was := m.paused_reason;
  -- The mandates trigger (039) clears paused_reason, stamps status_changed_at and writes the
  -- `mandate.active` audit row as the owner; this row adds why it had been paused and the owner's note.
  update public.mandates set status = 'active' where id = m.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mandate.resume', 'mandate:' || m.id, 'allowed',
          jsonb_build_object('mandate_id', m.id, 'agent_id', m.agent_id,
                             'paused_reason_was', v_was, 'note', v_note));

  return jsonb_build_object('ok', true, 'changed', true, 'mandate_id', m.id, 'status', 'active',
                            'meter', m.meter, 'gateway_key_id', m.gateway_key_id,
                            'expires_at', m.expires_at, 'paused_reason_was', v_was);
end;
$$;

comment on function public.mandate_resume(uuid, text) is
  'Admin only (is_admin(), ADR-0021 D4): a paused, unexpired mandate of an active agent → active, with a mandate.resume audit row (the previous pause reason and the owner''s note) next to the trigger''s mandate.active row. Refusals returned and audited: not_found, mandate_revoked, mandate_expired, agent_inactive, invalid_note. Returns {ok, changed, mandate_id, status, meter, gateway_key_id, expires_at}. The sentinel cannot call it.';

-- 2. sentinel_event_resolve ---------------------------------------------------------------------------
create or replace function public.sentinel_event_resolve(
  p_event_id bigint,
  p_note     text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  e        public.sentinel_events%rowtype;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_reason text;
  v_at     timestamptz;
begin
  if not public.is_admin() then
    raise exception 'sentinel_event_resolve: an admin session is required' using errcode = '42501';
  end if;

  if v_note is not null and char_length(v_note) > 500 then
    v_reason := 'invalid_note';
  else
    select * into e from public.sentinel_events where id = p_event_id for update;
    if not found then
      v_reason := 'not_found';
    elsif e.resolved_at is not null then
      return jsonb_build_object('ok', true, 'changed', false, 'event_id', e.id,
                                'resolved_at', e.resolved_at);
    end if;
  end if;

  if v_reason is not null then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'sentinel_event.resolve', 'sentinel_event:' || coalesce(p_event_id::text, 'null'),
            'refused', v_reason, jsonb_build_object('event_id', p_event_id, 'note', left(v_note, 500)));
    return jsonb_build_object('ok', false, 'reason', v_reason, 'event_id', p_event_id);
  end if;

  update public.sentinel_events set resolved_at = now() where id = e.id returning resolved_at into v_at;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'sentinel_event.resolve', 'sentinel_event:' || e.id, 'allowed',
          jsonb_build_object('event_id', e.id, 'rule', e.rule, 'severity', e.severity,
                             'action_taken', e.action_taken, 'mandate_id', e.subject_mandate_id,
                             'note', v_note));

  return jsonb_build_object('ok', true, 'changed', true, 'event_id', e.id, 'resolved_at', v_at);
end;
$$;

comment on function public.sentinel_event_resolve(bigint, text) is
  'Admin only (is_admin(), ADR-0021 D5): sets sentinel_events.resolved_at = now() on one open event and writes a sentinel_event.resolve audit row (rule, severity, action, the owner''s note). Already resolved → {ok, changed:false}; unknown or a note over 500 chars → {ok:false, reason} with a refused audit row.';

-- 3. sentinela_overview --------------------------------------------------------------------------------
-- The page's numbers in one read (PostgREST cannot group, and a month of ledger rows is too many to
-- page through): € on the api meter today and this month, total and per provider, agent, project and
-- mandate; the latest subscription window sample; every heartbeat. Mandates, events and templates the
-- page reads itself through RLS. Read-only, service_role only: the page's loader calls it after its
-- own admin check (src/app/(admin)/sentinela/data.ts).
--
-- Today and this month are the **UTC** day and month: budget windows, the gateway's own (Bifrost's
-- calendar-aligned budgets reset at 00:00 UTC; mandate_spend, 087). The page labels them "day (UTC)" /
-- "month (UTC)".
--
-- Per project: gateway rows carry no project, so a row without one counts for its mandate's project
-- when the mandate covers exactly one; a mandate with several (or none) is its own row (`mandate_id`,
-- `mandate_slug` = its agent's slug, `mandate_projects`; the page says "several projects (mandate …)");
-- only a row with no mandate at all stays "no project". The mandate's projects are the ones it has now
-- (mandates.project_ids), not the ones it had at the time of the call.
create or replace function public.sentinela_overview(p_now timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now         timestamptz := coalesce(p_now, now());
  -- Budget windows: UTC (the gateway's day and month).
  v_day_start   timestamptz := date_trunc('day', coalesce(p_now, now()), 'UTC');
  v_month_start timestamptz := date_trunc('month', coalesce(p_now, now()), 'UTC');
  v_out         jsonb;
begin
  with api as (
    -- project_id: the row's own, else its mandate's only project; project_mandate_id: the mandate
    -- of a row that has neither (several or no projects), its own bucket. Neither = no mandate.
    select u.occurred_at, u.cost_eur, u.provider, u.agent_id, u.mandate_id,
           coalesce(u.project_id,
                    case when cardinality(m.project_ids) = 1 then m.project_ids[1] end) as project_id,
           case when u.project_id is null and u.mandate_id is not null
                     and coalesce(cardinality(m.project_ids), 0) <> 1
                then u.mandate_id end as project_mandate_id,
           (u.occurred_at >= v_day_start) as today
      from public.usage_ledger u
      left join public.mandates m on m.id = u.mandate_id
     where u.meter = 'api'
       and u.occurred_at >= v_month_start
       and u.occurred_at < v_now
  ),
  latest_sub as (
    -- to_jsonb, so that a column of another migration (seven_day_resets_at, 060) is read when it is
    -- there and is simply null when it is not.
    select to_jsonb(u) as j, ag.slug as agent_slug
      from public.usage_ledger u
      left join public.agents ag on ag.id = u.agent_id
     where u.meter = 'subscription'
       and (u.five_hour_pct is not null or u.seven_day_pct is not null)
       and u.occurred_at <= v_now
     order by u.occurred_at desc, u.id desc
     limit 1
  )
  select jsonb_build_object(
    'now', v_now,
    'day_start', v_day_start,
    'month_start', v_month_start,
    'spend', jsonb_build_object(
      'today_eur', coalesce((select sum(a.cost_eur) from api a where a.today), 0),
      'month_eur', coalesce((select sum(a.cost_eur) from api a), 0),
      'by_provider', coalesce((
        select jsonb_agg(jsonb_build_object('provider', s.provider, 'today_eur', s.today_eur,
                                            'month_eur', s.month_eur)
                         order by s.month_eur desc, s.provider)
          from (select a.provider,
                       coalesce(sum(a.cost_eur) filter (where a.today), 0) as today_eur,
                       sum(a.cost_eur) as month_eur
                  from api a group by a.provider) s), '[]'::jsonb),
      'by_agent', coalesce((
        select jsonb_agg(jsonb_build_object('agent_id', s.agent_id, 'slug', ag.slug, 'name', ag.name,
                                            'today_eur', s.today_eur, 'month_eur', s.month_eur)
                         order by s.month_eur desc, ag.slug nulls last)
          from (select a.agent_id,
                       coalesce(sum(a.cost_eur) filter (where a.today), 0) as today_eur,
                       sum(a.cost_eur) as month_eur
                  from api a group by a.agent_id) s
          left join public.agents ag on ag.id = s.agent_id), '[]'::jsonb),
      'by_project', coalesce((
        select jsonb_agg(jsonb_build_object('project_id', s.project_id, 'name', p.name,
                                            'mandate_id', s.project_mandate_id, 'mandate_slug', pa.slug,
                                            'mandate_projects', cardinality(pm.project_ids),
                                            'today_eur', s.today_eur, 'month_eur', s.month_eur)
                         order by s.month_eur desc, p.name nulls last, pa.slug nulls last)
          from (select a.project_id, a.project_mandate_id,
                       coalesce(sum(a.cost_eur) filter (where a.today), 0) as today_eur,
                       sum(a.cost_eur) as month_eur
                  from api a group by a.project_id, a.project_mandate_id) s
          left join public.projects p on p.id = s.project_id
          left join public.mandates pm on pm.id = s.project_mandate_id
          left join public.agents pa on pa.id = pm.agent_id), '[]'::jsonb),
      'by_mandate', coalesce((
        select jsonb_agg(jsonb_build_object('mandate_id', s.mandate_id, 'today_eur', s.today_eur,
                                            'month_eur', s.month_eur)
                         order by s.month_eur desc)
          from (select a.mandate_id,
                       coalesce(sum(a.cost_eur) filter (where a.today), 0) as today_eur,
                       sum(a.cost_eur) as month_eur
                  from api a where a.mandate_id is not null group by a.mandate_id) s), '[]'::jsonb)
    ),
    'subscription', (
      select jsonb_build_object(
               'occurred_at', l.j -> 'occurred_at',
               'five_hour_pct', l.j -> 'five_hour_pct',
               'seven_day_pct', l.j -> 'seven_day_pct',
               'resets_at', l.j -> 'resets_at',
               'seven_day_resets_at', l.j -> 'seven_day_resets_at',
               'source', l.j -> 'source',
               'mandate_id', l.j -> 'mandate_id',
               'agent_slug', l.agent_slug)
        from latest_sub l),
    'heartbeats', coalesce((
      select jsonb_agg(jsonb_build_object(
                         'service', h.service, 'beat_at', h.beat_at, 'prev_beat_at', h.prev_beat_at,
                         'beats', h.beats,
                         'ok', h.detail -> 'ok',
                         'gateway', h.detail -> 'gateway',
                         'caps', h.detail -> 'caps',
                         'subscription_limits', h.detail -> 'subscription_limits')
                       order by h.service)
        from public.service_heartbeats h), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

comment on function public.sentinela_overview(timestamptz) is
  'service_role only: the Sentinel page''s numbers in one read: € on the api meter today and this month (UTC: the gateway''s budget windows), total and per provider/agent/project/mandate (a row without a project counts for its mandate''s only project; a mandate with several or none is its own row); the latest subscription window sample (5 h / 7 d, resets); every service heartbeat with its ok flag, gateway state, caps and subscription limits.';

-- 4. grants --------------------------------------------------------------------------------------------
revoke all on function public.mandate_resume(uuid, text)          from public, anon, authenticated, service_role;
revoke all on function public.sentinel_event_resolve(bigint, text) from public, anon, authenticated, service_role;
revoke all on function public.sentinela_overview(timestamptz)      from public, anon, authenticated, service_role;

grant execute on function public.mandate_resume(uuid, text)          to authenticated;
grant execute on function public.sentinel_event_resolve(bigint, text) to authenticated;
grant execute on function public.sentinela_overview(timestamptz)      to service_role;
