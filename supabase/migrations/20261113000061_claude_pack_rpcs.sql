-- ADR-0021 D2, D2b, D6 · docs/01-DATA-MODEL.md §9.14.12 · docs/02 §8
--
-- Claude Code pack, part 2 of 2: the two RPCs behind /api/hooks/claude-code.
--
--   function                           who        does
--   agent_session_event                key only   session_start / session_end / stop / task_event
--                                                 on agent_sessions (060); stop answers whether to
--                                                 remind the session, once, to update its torrelume task
--   agent_record_subscription_sample   key, meter one usage_ledger row (source claude_statusline) with
--                                     subscription   the 5-hour / 7-day window shares, ≤ 1 per mandate
--                                                 per minute
--
-- Same shape as the MCP RPCs (045/046): security definer, `search_path = ''`, the caller's key as
-- its sha256, agent_key_check (044, over mandate_authorize) decides the key, one audit_log row per
-- call through agent_audit → append_audit (allowed, or refused with its reason), refusals returned
-- as {ok:false, reason, stage} rather than raised so the refused row survives. An **unknown** key
-- writes no row here (anyone can present one): the route aggregates those per source IP, as
-- /api/mcp does (src/lib/mcp/guard.ts). `stage` says whether the key itself was refused (`key`:
-- the route charges the source IP) or the event (`event`).
--
-- Why not record_usage (042): it binds `source` to the database login (session_user), and
-- service_role (the app) may not call it; the app is the one that receives the status line's
-- samples. So this function writes the ledger row itself, for one source only
-- (`claude_statusline`), one meter only (`subscription`, no € ever, D2b), and only for the mandate
-- the key belongs to.
--
-- Grants: EXECUTE to service_role only (why: 045 header).

-- 1. agent_session_event ----------------------------------------------------------------------------
-- No capability is needed to report one's own session: the key's mandate must be active, unexpired
-- and its agent active (agent_key_check). A project, when given, must be one of the mandate's; a
-- task, when given, must be live and in one of the mandate's projects (`task_not_in_mandate`, the
-- same answer as an id that never existed). New sessions: ≤ 60 per mandate per rolling hour.
--
-- stop: "was the linked task updated during this session?" = a task_events row on it by this
-- mandate's agent (`agent:<slug>`: task_update, task_comment, a status change) other than its
-- creation, or a report attached to it by this agent, since the session last started or resumed
-- (compaction does not count as a start; when no start was ever seen, the 12 hours before the
-- session was first seen). `remind` is true only when it was not, the session was never reminded, and
-- Claude is not already continuing because of a Stop hook (`stop_hook_active`); the reminder is recorded
-- in the same statement, so two concurrent Stop hooks cannot both get it.
create or replace function public.agent_session_event(
  p_key_hash         text,
  p_event            text,
  p_session_id       text,
  p_project_id       uuid default null,
  p_task_id          uuid default null,
  p_cwd_name         text default null,
  p_source           text default null,
  p_model            text default null,
  p_end_reason       text default null,
  p_todo_kind        text default null,
  p_stop_hook_active boolean default false,
  p_request_id       text default null,
  p_ip               inet default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_new_per_hour constant integer := 60;
  c_events       constant text[] := array['session_start', 'session_end', 'stop', 'task_event'];
  v_action   text := case when p_event = any (c_events) then 'hooks.' || p_event else 'hooks.request' end;
  v_auth     jsonb := public.agent_key_check(p_key_hash);
  v_ident    jsonb;
  m          public.mandates%rowtype;
  s          public.agent_sessions%rowtype;
  v_reason   text;
  v_cwd      text := nullif(btrim(coalesce(p_cwd_name, '')), '');
  v_task_prj uuid;
  v_actor    text;
  v_since    timestamptz;
  v_updated  boolean;
  v_remind   boolean := false;
  v_stamp    timestamptz;
  v_meta     jsonb;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    if v_auth ->> 'reason' <> 'unknown_key' then
      perform public.agent_audit(v_auth, v_action, 'refused', v_auth ->> 'reason', null, null,
                                 p_request_id, '{}'::jsonb, p_ip);
    end if;
    return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason', 'stage', 'key');
  end if;

  select * into m from public.mandates where id = (v_auth ->> 'mandate_id')::uuid;
  v_ident := jsonb_build_object('key_prefix', v_auth ->> 'key_prefix', 'mandate_id', m.id,
                                'agent_id', m.agent_id, 'agent_slug', v_auth ->> 'agent_slug');

  if p_event is null or not (p_event = any (c_events)) then
    v_reason := 'invalid_event';
  elsif p_session_id is null or p_session_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' then
    v_reason := 'invalid_session_id';
  elsif v_cwd is not null and (char_length(v_cwd) > 100 or v_cwd ~ '[/\\[:cntrl:]]') then
    v_reason := 'invalid_cwd_name';
  elsif p_source is not null and p_source not in ('startup', 'resume', 'clear', 'compact', 'fork') then
    v_reason := 'invalid_source';
  elsif p_model is not null and p_model !~ '^[A-Za-z0-9][][A-Za-z0-9._:/@-]{0,119}$' then
    v_reason := 'invalid_model';
  elsif p_end_reason is not null and p_end_reason !~ '^[a-z][a-z_]{0,39}$' then
    v_reason := 'invalid_end_reason';
  elsif (p_event = 'task_event') <> (p_todo_kind is not null)
        or (p_todo_kind is not null and p_todo_kind not in ('created', 'completed')) then
    v_reason := 'invalid_kind';
  elsif p_event = 'stop' and p_task_id is null then
    v_reason := 'invalid_task_id';
  elsif p_request_id is not null and char_length(p_request_id) not between 1 and 128 then
    v_reason := 'invalid_request_id';
  elsif p_project_id is not null
        and (not (p_project_id = any (m.project_ids))
             or not exists (select 1 from public.projects pr where pr.id = p_project_id)) then
    -- An out-of-scope project and an unknown one get the same answer.
    v_reason := 'project_not_in_mandate';
  end if;

  if v_reason is null and p_task_id is not null then
    select t.project_id into v_task_prj
      from public.tasks t where t.id = p_task_id and t.deleted_at is null;
    if v_task_prj is null or not (v_task_prj = any (m.project_ids)) then
      v_reason := 'task_not_in_mandate';
    end if;
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, v_action, 'refused', v_reason, p_project_id,
                               'mandate:' || m.id, p_request_id,
                               case when p_session_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
                                    then jsonb_build_object('client_session_id', p_session_id)
                                    else '{}'::jsonb end,
                               p_ip);
    return v_ident || jsonb_build_object('ok', false, 'reason', v_reason, 'stage', 'event');
  end if;

  -- The session row: found, or created under the per-mandate cap. The advisory lock makes the
  -- count-then-insert atomic per mandate and serialises two first events of one session.
  select * into s from public.agent_sessions
   where mandate_id = m.id and client_session_id = p_session_id
     for update;
  if not found then
    perform pg_advisory_xact_lock(hashtextextended('torrelume.agent_session_new:' || m.id, 0));
    select * into s from public.agent_sessions
     where mandate_id = m.id and client_session_id = p_session_id
       for update;
    if not found then
      if (select count(*) from public.agent_sessions a
           where a.mandate_id = m.id and a.first_seen_at > now() - interval '1 hour') >= c_new_per_hour then
        perform public.agent_audit(v_auth, v_action, 'refused', 'rate_sessions', p_project_id,
                                   'mandate:' || m.id, p_request_id,
                                   jsonb_build_object('limit', c_new_per_hour, 'window', '1 hour'), p_ip);
        return v_ident || jsonb_build_object('ok', false, 'reason', 'rate_sessions', 'stage', 'event');
      end if;
      insert into public.agent_sessions (mandate_id, agent_id, client_session_id, last_event)
      values (m.id, m.agent_id, p_session_id, p_event)
      returning * into s;
    end if;
  end if;

  if p_event = 'session_start' then
    -- A resumed or compacted session starts again under the same id: it is live again.
    update public.agent_sessions
       set started_at = coalesce(started_at, now()),
           last_start_at = case when p_source = 'compact' then coalesce(last_start_at, now())
                                else now() end,
           start_source = coalesce(start_source, p_source),
           project_id = coalesce(p_project_id, project_id),
           task_id = coalesce(p_task_id, task_id),
           cwd_name = coalesce(v_cwd, cwd_name),
           model = coalesce(p_model, model),
           ended_at = null,
           end_reason = null
     where id = s.id
    returning * into s;
    v_meta := jsonb_build_object('source', p_source, 'cwd_name', v_cwd, 'model', p_model);

  elsif p_event = 'session_end' then
    update public.agent_sessions
       set ended_at = now(), end_reason = p_end_reason
     where id = s.id
    returning * into s;
    v_meta := jsonb_build_object('end_reason', p_end_reason);

  elsif p_event = 'stop' then
    v_actor := 'agent:' || (v_auth ->> 'agent_slug');
    v_since := coalesce(s.last_start_at, s.started_at, s.first_seen_at - interval '12 hours');
    v_updated := exists (select 1 from public.task_events e
                          where e.task_id = p_task_id and e.actor = v_actor
                            and e.type <> 'created' and e.created_at >= v_since)
              or exists (select 1 from public.reports r
                          where r.task_id = p_task_id and r.author_agent_id = m.agent_id
                            and r.created_at >= v_since);
    if not v_updated and not coalesce(p_stop_hook_active, false) then
      update public.agent_sessions
         set stop_reminded_at = now()
       where id = s.id and stop_reminded_at is null
      returning stop_reminded_at into v_stamp;
      v_remind := v_stamp is not null;
    end if;
    update public.agent_sessions set task_id = p_task_id where id = s.id returning * into s;
    v_meta := jsonb_build_object('task_id', p_task_id, 'task_updated', v_updated, 'remind', v_remind,
                                 'stop_hook_active', coalesce(p_stop_hook_active, false));

  else -- task_event: a count, never the todo itself
    update public.agent_sessions
       set todos_created = todos_created + case when p_todo_kind = 'created' then 1 else 0 end,
           todos_completed = todos_completed + case when p_todo_kind = 'completed' then 1 else 0 end
     where id = s.id
    returning * into s;
    v_meta := jsonb_build_object('kind', p_todo_kind);
  end if;

  update public.agent_sessions
     set last_event = p_event, last_event_at = now(), event_count = event_count + 1
   where id = s.id
  returning * into s;

  perform public.agent_audit(v_auth, v_action, 'allowed', null,
                             coalesce(s.project_id, v_task_prj), 'agent_session:' || s.id, p_request_id,
                             jsonb_strip_nulls(v_meta || jsonb_build_object('client_session_id', p_session_id)),
                             p_ip);

  return v_ident || jsonb_build_object(
    'ok', true,
    'event', p_event,
    'session', jsonb_build_object('id', s.id, 'started_at', s.started_at, 'ended_at', s.ended_at,
                                  'project_id', s.project_id, 'task_id', s.task_id,
                                  'event_count', s.event_count),
    'remind', v_remind,
    'task_updated', v_updated,
    'reminded_before', p_event = 'stop' and not v_remind and s.stop_reminded_at is not null
  );
end;
$$;

comment on function public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet) is
  'service_role only, /api/hooks/claude-code: records session_start / session_end / stop / task_event of a Claude Code session in agent_sessions for the key''s mandate (project and task must be in the mandate; cwd basename only; ≤ 60 new sessions per mandate per hour). stop answers remind (once per session) when the linked task got no update by this agent since the session started. {ok, event, session, remind, task_updated, reminded_before, key_prefix, mandate_id, agent_id, agent_slug} or {ok:false, reason, stage}. Audited.';

-- 2. agent_record_subscription_sample ------------------------------------------------------------------
-- The status line's two windows (`rate_limits.five_hour` / `seven_day`: used_percentage 0–100,
-- resets_at), sampled at most once a minute per machine by
-- integrations/claude-code/statusline.sh. Refused unless the key's mandate is on the subscription meter
-- (`meter_not_subscription`) and made from the mac_sessions template (`not_sample_source`). Checks: no NaN,
-- each share in [0, 100], at least one of the two, observed in [now − 2 min, now + 1 min] (the status
-- line sends at once), each reset inside its window's reach ([now − 15 min, now + 5 h 15 min] and
-- [now − 15 min, now + 7 days 1 h]). Deduped per mandate per minute of observation (external_id
-- `statusline:<mandate>:<epoch minute of observed_at>`): with the 3-minute window that is at most
-- three or four rows a minute even for a client that lies about observed_at, and a stale sample can
-- never take the slot of the current minute. A duplicate answers {recorded:false, duplicate:true}.
create or replace function public.agent_record_subscription_sample(
  p_key_hash            text,
  p_five_hour_pct       numeric default null,
  p_seven_day_pct       numeric default null,
  p_five_hour_resets_at timestamptz default null,
  p_seven_day_resets_at timestamptz default null,
  p_observed_at         timestamptz default null,
  p_request_id          text default null,
  p_ip                  inet default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth   jsonb := public.agent_key_check(p_key_hash);
  v_ident  jsonb;
  m        public.mandates%rowtype;
  v_reason text;
  v_ext    text;
  v_id     bigint;
  v_dup    boolean := false;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    if v_auth ->> 'reason' <> 'unknown_key' then
      perform public.agent_audit(v_auth, 'hooks.subscription_sample', 'refused', v_auth ->> 'reason',
                                 null, null, p_request_id, '{}'::jsonb, p_ip);
    end if;
    return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason', 'stage', 'key');
  end if;

  select * into m from public.mandates where id = (v_auth ->> 'mandate_id')::uuid;
  v_ident := jsonb_build_object('key_prefix', v_auth ->> 'key_prefix', 'mandate_id', m.id,
                                'agent_id', m.agent_id, 'agent_slug', v_auth ->> 'agent_slug');

  -- NaN compares greater than every number in Postgres and ±Infinity is a numeric too (PG 14+), so
  -- each is named explicitly before the range check.
  if m.meter <> 'subscription' then
    v_reason := 'meter_not_subscription';
  -- The plan's window shares come from the owner's own Claude Code sessions only (template mac_sessions).
  -- A mandate from any other template (ci_claude, a hand-made one) is refused, so a CI runner's
  -- or a leaked key's numbers can never steer the window rule (mandates.role = the template it was made
  -- from, 039).
  elsif m.role is distinct from 'mac_sessions' then
    v_reason := 'not_sample_source';
  elsif p_five_hour_pct is null and p_seven_day_pct is null then
    v_reason := 'empty_sample';
  elsif p_five_hour_pct is not null
        and (p_five_hour_pct = 'NaN'::numeric or p_five_hour_pct < 0 or p_five_hour_pct > 100) then
    v_reason := 'invalid_five_hour_pct';
  elsif p_seven_day_pct is not null
        and (p_seven_day_pct = 'NaN'::numeric or p_seven_day_pct < 0 or p_seven_day_pct > 100) then
    v_reason := 'invalid_seven_day_pct';
  elsif p_observed_at is null or p_observed_at < now() - interval '2 minutes'
        or p_observed_at > now() + interval '1 minute' then
    v_reason := 'invalid_observed_at';
  elsif p_five_hour_resets_at is not null
        and (p_five_hour_resets_at < now() - interval '15 minutes'
             or p_five_hour_resets_at > now() + interval '5 hours 15 minutes') then
    v_reason := 'invalid_five_hour_resets_at';
  elsif p_seven_day_resets_at is not null
        and (p_seven_day_resets_at < now() - interval '15 minutes'
             or p_seven_day_resets_at > now() + interval '7 days 1 hour') then
    v_reason := 'invalid_seven_day_resets_at';
  elsif p_request_id is not null and char_length(p_request_id) not between 1 and 128 then
    v_reason := 'invalid_request_id';
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'hooks.subscription_sample', 'refused', v_reason, null,
                               'mandate:' || m.id, p_request_id, '{}'::jsonb, p_ip);
    return v_ident || jsonb_build_object('ok', false, 'reason', v_reason, 'stage', 'event');
  end if;

  v_ext := 'statusline:' || m.id || ':' || floor(extract(epoch from p_observed_at) / 60)::bigint;

  insert into public.usage_ledger (
    occurred_at, mandate_id, agent_id, project_id, meter, provider, model,
    five_hour_pct, seven_day_pct, resets_at, seven_day_resets_at, source, external_id
  ) values (
    p_observed_at, m.id, m.agent_id, null, 'subscription', 'anthropic', null,
    round(p_five_hour_pct, 2), round(p_seven_day_pct, 2), p_five_hour_resets_at, p_seven_day_resets_at,
    'claude_statusline', v_ext
  )
  on conflict (source, external_id) where external_id is not null do nothing
  returning id into v_id;

  if v_id is null then
    v_dup := true;
    select u.id into v_id from public.usage_ledger u
     where u.source = 'claude_statusline' and u.external_id = v_ext;
  end if;

  perform public.agent_audit(v_auth, 'hooks.subscription_sample', 'allowed', null, null,
                             'usage_ledger:' || v_id, p_request_id,
                             jsonb_strip_nulls(jsonb_build_object(
                               'five_hour_pct', round(p_five_hour_pct, 2),
                               'seven_day_pct', round(p_seven_day_pct, 2),
                               'duplicate', v_dup)),
                             p_ip);

  return v_ident || jsonb_build_object('ok', true, 'recorded', not v_dup, 'duplicate', v_dup,
                                       'ledger_id', v_id);
end;
$$;

comment on function public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet) is
  'service_role only, /api/hooks/claude-code subscription_sample: one usage_ledger row (meter subscription, source claude_statusline, provider anthropic, no €) with the 5-hour / 7-day shares and resets, for a mac_sessions mandate on the subscription meter only (any other template: not_sample_source); NaN/range/time-window checks; ≤ 1 row per mandate per minute of observation (external_id). {ok, recorded, duplicate, ledger_id, key_prefix, mandate_id, agent_id, agent_slug} or {ok:false, reason, stage}. Audited.';

-- 3. grants ------------------------------------------------------------------------------------------------
revoke all on function public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)
  from public, anon, authenticated, service_role;

grant execute on function public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)
  to service_role;
grant execute on function public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)
  to service_role;
