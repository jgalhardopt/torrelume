-- A key may report Claude Code sessions only when its mandate holds the `session.open` capability.
-- ADR-0021 D3, D6 · docs/01-DATA-MODEL.md §9.14.12 · docs/02 §8
--
-- `session.open` (ADR-0021 D3's catalogue, 037) becomes the capability that lets a key report its
-- Claude Code sessions through /api/hooks/claude-code. Until now agent_session_event needed none, so
-- any live mandate key (a builder's, a checker's) could create agent_sessions rows and Stop
-- reminders for itself; a key now records sessions only where the owner granted it.
--
--   agent_session_event   redefined with 061's signature, grants and result; the body is 061's
--                         except the block marked `084:`: a mandate without session.open is
--                         refused with reason `capability_missing` at stage `event` (the key itself
--                         is fine, so the route answers 422 and does not charge the source IP), one
--                         refused audit row (metadata capability = session.open), checked before the
--                         event's own fields.
--   mac_sessions template gains session.open (the owner's own sessions are what the hooks are for).
--                         039 seeds templates with `on conflict do nothing`, so this update is guarded:
--                         only when the template does not hold it yet, adding the one capability
--                         and keeping every other value as it is (the owner's edits stay). No other
--                         template gets it; the owner can grant it to a ci_claude or api mandate one
--                         by one.
--
-- Existing mandates are not rewritten: a mac_sessions mandate made before this needs session.open
-- added by the owner (Sentinel page) before its sessions record again; the refusal names the reason.
-- agent_record_subscription_sample (083) needs no capability: it is already limited to mac_sessions
-- mandates on the subscription meter. Re-runnable.

-- 1. agent_session_event ------------------------------------------------------------------------------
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

  -- 084: recording a session needs the session.open capability (the mac_sessions template holds it,
  -- see 2. below). Checked first, as mandate_authorize checks a capability before anything the call
  -- carries: a key outside its grant is told that, whatever the event says.
  if not ('session.open'::public.mandate_capability = any (m.capabilities)) then
    v_reason := 'capability_missing';
  elsif p_event is null or not (p_event = any (c_events)) then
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
                                    else '{}'::jsonb end
                               || case when v_reason = 'capability_missing'
                                       then jsonb_build_object('capability', 'session.open')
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
  'service_role only, /api/hooks/claude-code: records session_start / session_end / stop / task_event of a Claude Code session in agent_sessions for the key''s mandate, which must hold session.open (else capability_missing, stage event); project and task must be in the mandate; cwd basename only; ≤ 60 new sessions per mandate per hour. stop answers remind (once per session) when the linked task got no update by this agent since the session started. {ok, event, session, remind, task_updated, reminded_before, key_prefix, mandate_id, agent_id, agent_slug} or {ok:false, reason, stage}. Audited.';

-- `create or replace` keeps 061's grants; restated so this file alone says who may call it.
revoke all on function public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)
  from public, anon, authenticated, service_role;
grant execute on function public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)
  to service_role;

-- 2. the mac_sessions template holds session.open -------------------------------------------------------
update public.mandate_templates
   set capabilities = array(select distinct c from unnest(capabilities || 'session.open'::public.mandate_capability) as c
                             order by c)
 where role = 'mac_sessions'
   and not ('session.open'::public.mandate_capability = any (capabilities));
