-- ADR-0021 D5 ("Everything else waits for the morning briefing") · docs/01-DATA-MODEL.md §9.14.11
--
-- Sentinel v1, part 3 of 3: the numbers behind the Sentinel section of the morning briefing, in
-- one read. The briefing (src/lib/agent-api, service_role) cannot group through PostgREST, and a
-- month of ledger rows is too many to page through, so the database sums them:
--
--   spend         € on the api meter, yesterday and this month, total and per provider, agent and
--                 project; each agent's monthly budget (sum over its live mandates). Yesterday and
--                 the month are **UTC**: they are budget windows, and the gateway's calendar-aligned
--                 budgets reset at 00:00 UTC (087 gives mandate_spend the same windows).
--                 Per project: a row without a project counts for its mandate's project when the
--                 mandate covers exactly one; a mandate with several (or none) is its own row
--                 (mandate_id, mandate_slug, mandate_projects; the briefing names it "several
--                 projects (mandate …)"); only a row with no mandate stays "no project".
--                 The mandate's projects as they are now (mandates.project_ids).
--   subscription  the latest window sample from a mac_sessions mandate (the template for the owner's
--                 own Claude Code sessions, the one source of these samples): the 5-hour / 7-day share
--                 and their resets. The claude_statusline rows keep the 7-day reset in
--                 seven_day_resets_at (060), read through to_jsonb so this also runs before 060
--   refused       refused torrelume calls (audit_log) and refused gateway calls (usage_ledger) yesterday,
--                 **the owner's day**, not the UTC one: an attempt count, not a budget, like the
--                 sentinel's own daily refusal count. Here it is the day of one fixed time zone
--                 (Europe/Lisbon; 20261226000140 replaces it with the instance's time zone). Gateway
--                 outcomes refused_budget, refused_rate, refused_mandate and refused_paused (085: a
--                 key that a pause or the kill switch disabled), compared as text so this also runs
--                 before 085 adds the value.
--                 By reason / outcome and by mandate, counted in attempts: /api/mcp and
--                 /api/hooks/claude-code fold the failures of callers without a verified key into one
--                 `mcp.auth` / `hooks.auth` row per IP per minute carrying `metadata.count`
--                 (src/lib/mcp/guard.ts), and such a row weighs its count (1..1 000 000); every
--                 other row weighs 1
--   expiring      live mandates that expire within p_expiring_days (default 7)
--   events        open sentinel events by severity, critical ones the owner was not told about, the latest 15
--   heartbeats    each service's last beat and detail (the sentinel's carries its effective caps)
--
-- Read-only, stable, service_role only.

create or replace function public.sentinel_briefing(
  p_now           timestamptz default now(),
  p_expiring_days integer default 7
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- Budget windows (spend): UTC, the gateway's day and month. A UTC day is always 24 hours.
  v_day_start   timestamptz := date_trunc('day', p_now, 'UTC');
  v_yday_start  timestamptz := date_trunc('day', p_now, 'UTC') - interval '1 day';
  v_month_start timestamptz := date_trunc('month', p_now, 'UTC');
  -- Not a budget (refused attempts "yesterday"): the owner's day, in one fixed time zone (see header).
  v_ref_until   timestamptz := date_trunc('day', p_now, 'Europe/Lisbon');
  v_ref_since   timestamptz := date_add(date_trunc('day', p_now, 'Europe/Lisbon'), interval '-1 day', 'Europe/Lisbon');
  v_out         jsonb;
begin
  if p_expiring_days is null or p_expiring_days < 0 or p_expiring_days > 366 then
    raise exception 'sentinel_briefing: p_expiring_days must be 0..366' using errcode = '22023';
  end if;

  with api as (
    -- project_id: the row's own, else its mandate's only project; project_mandate_id: the mandate
    -- of a row that has neither (several or no projects), its own bucket. Neither = no mandate.
    select u.occurred_at, u.cost_eur, u.provider, u.agent_id,
           coalesce(u.project_id,
                    case when cardinality(m.project_ids) = 1 then m.project_ids[1] end) as project_id,
           case when u.project_id is null and u.mandate_id is not null
                     and coalesce(cardinality(m.project_ids), 0) <> 1
                then u.mandate_id end as project_mandate_id
      from public.usage_ledger u
      left join public.mandates m on m.id = u.mandate_id
     where u.meter = 'api'
       and u.occurred_at >= least(v_yday_start, v_month_start)
       and u.occurred_at < p_now
  ),
  windows as (
    select 'yesterday'::text as name, v_yday_start as since, v_day_start as until
    union all
    select 'month', v_month_start, p_now
  ),
  per_window as (
    select w.name,
           jsonb_build_object(
             'total_eur', coalesce((select sum(a.cost_eur) from api a
                                     where a.occurred_at >= w.since and a.occurred_at < w.until), 0),
             'by_provider', coalesce((
               select jsonb_agg(jsonb_build_object('provider', s.provider, 'eur', s.eur) order by s.eur desc, s.provider)
                 from (select a.provider, sum(a.cost_eur) as eur from api a
                        where a.occurred_at >= w.since and a.occurred_at < w.until
                        group by a.provider) s), '[]'::jsonb),
             'by_agent', coalesce((
               select jsonb_agg(jsonb_build_object('agent_id', s.agent_id, 'slug', ag.slug, 'eur', s.eur)
                                order by s.eur desc, ag.slug nulls last)
                 from (select a.agent_id, sum(a.cost_eur) as eur from api a
                        where a.occurred_at >= w.since and a.occurred_at < w.until
                        group by a.agent_id) s
                 left join public.agents ag on ag.id = s.agent_id), '[]'::jsonb),
             'by_project', coalesce((
               select jsonb_agg(jsonb_build_object('project_id', s.project_id, 'name', p.name,
                                                   'mandate_id', s.project_mandate_id, 'mandate_slug', pa.slug,
                                                   'mandate_projects', cardinality(pm.project_ids),
                                                   'eur', s.eur)
                                order by s.eur desc, p.name nulls last, pa.slug nulls last)
                 from (select a.project_id, a.project_mandate_id, sum(a.cost_eur) as eur from api a
                        where a.occurred_at >= w.since and a.occurred_at < w.until
                        group by a.project_id, a.project_mandate_id) s
                 left join public.projects p on p.id = s.project_id
                 left join public.mandates pm on pm.id = s.project_mandate_id
                 left join public.agents pa on pa.id = pm.agent_id), '[]'::jsonb)
           ) as body
      from windows w
  ),
  -- Refused torrelume calls yesterday (the owner's day), each with its weight in attempts (header, "refused").
  refused_audit as (
    select l.actor_mandate_id, l.actor_agent_id, l.reason,
           case when l.action in ('mcp.auth', 'hooks.auth') and l.actor_mandate_id is null
                     and jsonb_typeof(l.metadata -> 'count') = 'number'
                then greatest(1, least(floor((l.metadata ->> 'count')::numeric), 1000000))::bigint
                else 1::bigint end as n
      from public.audit_log l
     where l.outcome = 'refused' and l.occurred_at >= v_ref_since and l.occurred_at < v_ref_until
  )
  select jsonb_build_object(
    'now', p_now,
    -- the spend (budget) windows, UTC
    'day_start', v_day_start,
    'yesterday_start', v_yday_start,
    'month_start', v_month_start,
    -- the refused-attempts window, the owner's day
    'refused_since', v_ref_since,
    'refused_until', v_ref_until,
    'spend', (select jsonb_object_agg(pw.name, pw.body) from per_window pw),
    'agent_month_budgets', coalesce((
      select jsonb_agg(jsonb_build_object('agent_id', b.agent_id, 'slug', ag.slug, 'eur_per_month', b.eur)
                       order by ag.slug)
        from (select m.agent_id, sum(m.eur_per_month) as eur
                from public.mandates m
               where m.meter = 'api' and m.status in ('active', 'paused') and m.eur_per_month is not null
               group by m.agent_id) b
        join public.agents ag on ag.id = b.agent_id), '[]'::jsonb),
    'subscription', (
      select jsonb_build_object('occurred_at', u.occurred_at, 'five_hour_pct', u.five_hour_pct,
                                'seven_day_pct', u.seven_day_pct, 'resets_at', u.resets_at,
                                'seven_day_resets_at', to_jsonb(u) -> 'seven_day_resets_at',
                                'source', u.source)
        from public.usage_ledger u
        join public.mandates sm on sm.id = u.mandate_id and sm.role = 'mac_sessions'
       where u.meter = 'subscription'
         and (u.five_hour_pct is not null or u.seven_day_pct is not null)
         and u.occurred_at <= p_now
       order by u.occurred_at desc
       limit 1),
    'refused', jsonb_build_object(
      'audit_total', (select coalesce(sum(r.n), 0)::bigint from refused_audit r),
      'audit_unknown_key', (select coalesce(sum(r.n), 0)::bigint from refused_audit r
                             where r.actor_mandate_id is null),
      -- Every reason with its count (a few dozen at most), so the briefing can split scope from
      -- ordinary refusals exactly (src/lib/sentinel/refusals.ts decides which is which).
      'audit_by_reason', coalesce((
        select jsonb_agg(jsonb_build_object('reason', r.reason, 'count', r.n) order by r.n desc, r.reason)
          from (select a.reason, sum(a.n)::bigint as n from refused_audit a
                 group by a.reason) r), '[]'::jsonb),
      'gateway_by_outcome', coalesce((
        select jsonb_agg(jsonb_build_object('outcome', r.outcome, 'count', r.n) order by r.n desc, r.outcome)
          from (select u.outcome::text as outcome, count(*) as n from public.usage_ledger u
                 where u.outcome::text in ('refused_budget', 'refused_rate', 'refused_mandate', 'refused_paused')
                   and u.occurred_at >= v_ref_since and u.occurred_at < v_ref_until
                 group by u.outcome) r), '[]'::jsonb),
      'audit', coalesce((
        select jsonb_agg(jsonb_build_object('mandate_id', r.actor_mandate_id, 'slug', ag.slug,
                                            'reason', r.reason, 'count', r.n)
                         order by r.n desc, r.reason)
          from (select a.actor_mandate_id, a.actor_agent_id, a.reason, sum(a.n)::bigint as n
                  from refused_audit a
                 group by 1, 2, 3
                 order by sum(a.n) desc
                 limit 20) r
          left join public.agents ag on ag.id = r.actor_agent_id), '[]'::jsonb),
      'gateway_total', (select count(*) from public.usage_ledger u
                         where u.outcome::text in ('refused_budget', 'refused_rate', 'refused_mandate', 'refused_paused')
                           and u.occurred_at >= v_ref_since and u.occurred_at < v_ref_until),
      'gateway', coalesce((
        select jsonb_agg(jsonb_build_object('mandate_id', r.mandate_id, 'slug', ag.slug,
                                            'outcome', r.outcome, 'count', r.n)
                         order by r.n desc, r.outcome)
          from (select u.mandate_id, u.agent_id, u.outcome::text as outcome, count(*) as n
                  from public.usage_ledger u
                 where u.outcome::text in ('refused_budget', 'refused_rate', 'refused_mandate', 'refused_paused')
                   and u.occurred_at >= v_ref_since and u.occurred_at < v_ref_until
                 group by 1, 2, 3
                 order by count(*) desc
                 limit 20) r
          left join public.agents ag on ag.id = r.agent_id), '[]'::jsonb)),
    'expiring', coalesce((
      select jsonb_agg(jsonb_build_object('mandate_id', m.id, 'slug', ag.slug, 'role', m.role,
                                          'status', m.status, 'expires_at', m.expires_at)
                       order by m.expires_at)
        from public.mandates m
        join public.agents ag on ag.id = m.agent_id
       where m.status in ('active', 'paused')
         and m.expires_at <= p_now + make_interval(days => p_expiring_days)), '[]'::jsonb),
    'events', jsonb_build_object(
      'open_digest',   (select count(*) from public.sentinel_events e where e.resolved_at is null and e.severity = 'digest'),
      'open_alert',    (select count(*) from public.sentinel_events e where e.resolved_at is null and e.severity = 'alert'),
      'open_critical', (select count(*) from public.sentinel_events e where e.resolved_at is null and e.severity = 'critical'),
      'unnotified_critical', (select count(*) from public.sentinel_events e
                               where e.resolved_at is null and e.severity = 'critical' and e.notified_at is null),
      'latest', coalesce((
        select jsonb_agg(jsonb_build_object('id', e.id, 'created_at', e.created_at, 'rule', e.rule,
                                            'severity', e.severity, 'action_taken', e.action_taken,
                                            'mandate_id', e.subject_mandate_id,
                                            'summary', left(e.detail ->> 'summary', 200),
                                            'notified', e.notified_at is not null)
                         order by e.created_at desc, e.id desc)
          from (select * from public.sentinel_events e
                 where e.resolved_at is null
                 order by e.created_at desc, e.id desc
                 limit 15) e), '[]'::jsonb)),
    'heartbeats', coalesce((
      select jsonb_agg(jsonb_build_object('service', h.service, 'beat_at', h.beat_at, 'detail', h.detail)
                       order by h.service)
        from public.service_heartbeats h), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

comment on function public.sentinel_briefing(timestamptz, integer) is
  'service_role only: the Sentinel section of the morning briefing (ADR-0021 D5) in one read (spend yesterday/month — UTC budget windows — per provider/agent/project, a row without a project attributed through its mandate; agent budgets, latest subscription sample, refused calls yesterday — the owner''s day, not the UTC one —, mandates expiring, open events, heartbeats).';

revoke all on function public.sentinel_briefing(timestamptz, integer) from public, anon, authenticated, service_role;
grant execute on function public.sentinel_briefing(timestamptz, integer) to service_role;
