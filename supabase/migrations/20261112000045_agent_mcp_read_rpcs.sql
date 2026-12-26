-- ADR-0021 D2, D3, D6 · docs/01-DATA-MODEL.md §9.14.10 · docs/02 §7
--
-- torrelume MCP server, part 3 of 4: the session check and the two read RPCs.
--
--   function            capability     does
--   agent_mcp_session   (key only)     who is calling: mandate, capabilities, projects; audits refusals
--   agent_project_get   project.read   one project (context, goals, phase, open tasks, reports) or the
--                                      list of the mandate's projects
--   agent_task_list     task.read      a project's tasks, filtered and paged
--
-- The pattern is agent_set_phase's (042): security definer, `search_path = ''`, the caller's key as
-- its sha256, mandate_authorize decides, one audit_log row per call (allowed or refused, with the
-- reason), refusals returned as {ok:false, reason} rather than raised so the refused row survives.
--
-- Grants: EXECUTE to service_role only. /api/mcp runs on the server, verifies the bearer key's
-- format, hashes it and calls these with the service-role client the Agent API already uses
-- (src/lib/supabase/service.ts). The agent never holds that client or its key, and the functions
-- decide everything from the key hash, so the caller role needs nothing but EXECUTE. A narrower
-- role (its own JWT for PostgREST) would put the JWT signing secret on the app, which is worse than
-- reusing a credential it already has; and service_role can already read these tables directly, so
-- EXECUTE adds no reach it lacks.

-- 1. agent_mcp_session -------------------------------------------------------------------------------------
-- Called by the route on every request before anything else. Refused for a key the database
-- knows (revoked, no mandate, mandate not active, agent inactive) → one `refused` audit row (action
-- names the MCP method) and {ok:false, reason}. An **unknown** key writes nothing here: anyone can
-- present one, so one row per request would let an unauthenticated caller write to the log at will;
-- the route aggregates those per source IP instead (≤ 1 row per IP per minute, with a count).
-- Allowed → the caller's identity; an `allowed` row only when p_audit_allowed (the route sets it for a
-- well-formed initialize and for tools/list; a tool call is audited by its own RPC, ping and
-- notifications touch no data and are not).
create or replace function public.agent_mcp_session(
  p_key_hash      text,
  p_action        text default 'mcp.request',
  p_audit_allowed boolean default false,
  p_tool          text default null,
  p_request_id    text default null,
  p_ip            inet default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_action   text := case
    when p_action in ('mcp.initialize', 'mcp.tools_list', 'mcp.tools_call', 'mcp.ping',
                      'mcp.notification', 'mcp.request') then p_action
    else 'mcp.request' end;
  v_meta     jsonb := case when p_tool ~ '^[a-z][a-z0-9_]{0,63}$'
                           then jsonb_build_object('tool', p_tool) else '{}'::jsonb end;
  v_auth     jsonb := public.agent_key_check(p_key_hash);
  m          public.mandates%rowtype;
  v_projects jsonb;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    if v_auth ->> 'reason' <> 'unknown_key' then
      perform public.agent_audit(v_auth, v_action, 'refused', v_auth ->> 'reason', null, null,
                                 p_request_id, v_meta, p_ip);
    end if;
    return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason');
  end if;

  select * into m from public.mandates where id = (v_auth ->> 'mandate_id')::uuid;

  -- A verified key bumps last_used_at. Done here, as the definer, so the route never
  -- writes api_keys (service_role keeps only UPDATE(last_used_at) there); at most once a minute.
  update public.api_keys
     set last_used_at = now()
   where id = (v_auth ->> 'key_id')::uuid
     and (last_used_at is null or last_used_at < now() - interval '1 minute');

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'slug', p.slug, 'name', p.name)
                            order by p.name, p.id), '[]'::jsonb)
    into v_projects
    from public.projects p
   where p.id = any (m.project_ids);

  if coalesce(p_audit_allowed, false) then
    perform public.agent_audit(v_auth, v_action, 'allowed', null, null, 'mandate:' || m.id,
                               p_request_id, v_meta, p_ip);
  end if;

  return jsonb_build_object(
    'ok', true,
    'key_prefix', v_auth ->> 'key_prefix',
    'mandate_id', m.id,
    'agent_id', m.agent_id,
    'agent_slug', v_auth ->> 'agent_slug',
    'role', m.role,
    'capabilities', to_jsonb(m.capabilities),
    'expires_at', m.expires_at,
    'projects', v_projects
  );
end;
$$;

comment on function public.agent_mcp_session(text, text, boolean, text, text, inet) is
  'service_role only: the MCP route''s key check. {ok, key_prefix, mandate_id, agent_id, agent_slug, role, capabilities, expires_at, projects[{id,slug,name}]} or {ok:false, reason} (+ refused audit row, except for an unknown key: the route aggregates those per IP). Allowed rows only when p_audit_allowed.';

-- 2. agent_project_get -------------------------------------------------------------------------------------
-- With a project: its context (context_md / goals_md cut at 20 000 characters each, named in
-- `truncated`), phase, open-task counts, the top 25 open tasks (HITL > priority > deadline) and the
-- current version of up to 20 reports (metadata only). Without one: the mandate's projects, so an
-- agent can find its ids. An out-of-scope project and a missing one get the same refusal.
create or replace function public.agent_project_get(
  p_key_hash   text,
  p_project_id uuid default null,
  p_request_id text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_body_max    constant integer := 20000;
  c_top_max     constant integer := 25;
  c_reports_max constant integer := 20;
  v_auth     jsonb;
  v_ids      uuid[];
  p          public.projects%rowtype;
  v_projects jsonb;
  v_counts   jsonb;
  v_top      jsonb;
  v_reports  jsonb;
begin
  -- list mode -------------------------------------------------------------------------------------
  if p_project_id is null then
    v_auth := public.agent_grant_check(p_key_hash, 'project.read');
    if not coalesce((v_auth ->> 'ok')::boolean, false) then
      perform public.agent_audit(v_auth, 'project.list', 'refused', v_auth ->> 'reason', null, null,
                                 p_request_id);
      return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason');
    end if;

    select m.project_ids into v_ids from public.mandates m where m.id = (v_auth ->> 'mandate_id')::uuid;

    select coalesce(jsonb_agg(jsonb_build_object(
             'id', pr.id, 'slug', pr.slug, 'name', pr.name, 'summary', pr.summary,
             'status', pr.status, 'phase', pr.phase, 'phase_note', pr.phase_note,
             'open_tasks', (select count(*) from public.tasks t
                             where t.project_id = pr.id and t.deleted_at is null
                               and t.archived_at is null and t.status not in ('done', 'cancelled')),
             'hitl', (select count(*) from public.tasks t
                       where t.project_id = pr.id and t.deleted_at is null and t.archived_at is null
                         and t.is_ai_blocker and t.status not in ('done', 'cancelled')))
             order by pr.name, pr.id), '[]'::jsonb)
      into v_projects
      from public.projects pr
     where pr.id = any (v_ids);

    perform public.agent_audit(v_auth, 'project.list', 'allowed', null, null,
                               'mandate:' || (v_auth ->> 'mandate_id'), p_request_id,
                               jsonb_build_object('count', jsonb_array_length(v_projects)));
    return jsonb_build_object('ok', true, 'projects', v_projects);
  end if;

  -- one project -----------------------------------------------------------------------------------
  v_auth := public.mandate_authorize(p_key_hash, 'project.read', p_project_id);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    perform public.agent_audit(v_auth, 'project.get', 'refused', v_auth ->> 'reason', p_project_id,
                               'project:' || p_project_id, p_request_id);
    return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason');
  end if;

  select * into p from public.projects where id = p_project_id;

  select jsonb_build_object(
           'total', count(*),
           'by_status', jsonb_build_object(
             'todo', count(*) filter (where t.status = 'todo'),
             'in_progress', count(*) filter (where t.status = 'in_progress'),
             'blocked', count(*) filter (where t.status = 'blocked'),
             'review', count(*) filter (where t.status = 'review'),
             'inbox', count(*) filter (where t.status = 'inbox')),
           'hitl', count(*) filter (where t.is_ai_blocker),
           'urgent', count(*) filter (where t.priority = 'urgent'),
           'overdue', count(*) filter (where t.deadline_at < now()))
    into v_counts
    from public.tasks t
   where t.project_id = p.id and t.deleted_at is null and t.archived_at is null
     and t.status not in ('done', 'cancelled');

  -- `t` (the table alias) is typed public.tasks; a subquery alias would be an anonymous record.
  select coalesce(jsonb_agg(public.agent_task_json(to_jsonb(x.task)) order by x.rn), '[]'::jsonb)
    into v_top
    from (select t as task,
                 row_number() over (order by t.is_ai_blocker desc, t.priority, t.deadline_at nulls last,
                                             t.updated_at desc, t.id) as rn
            from public.tasks t
           where t.project_id = p.id and t.deleted_at is null and t.archived_at is null
             and t.status not in ('done', 'cancelled')
           order by rn
           limit c_top_max) x;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'series_id', r.series_id, 'version', r.version, 'title', r.title,
           'task_id', r.task_id, 'author_kind', r.author_kind, 'chars', char_length(r.body_md),
           'created_at', r.created_at) order by r.created_at desc, r.id), '[]'::jsonb)
    into v_reports
    from (select * from public.reports rp
           where rp.project_id = p.id and rp.superseded_by is null
           order by rp.created_at desc, rp.id
           limit c_reports_max) r;

  perform public.agent_audit(v_auth, 'project.get', 'allowed', null, p.id, 'project:' || p.id,
                             p_request_id);

  return jsonb_build_object(
    'ok', true,
    'project', jsonb_build_object(
      'id', p.id, 'slug', p.slug, 'name', p.name, 'summary', p.summary, 'status', p.status,
      'phase', p.phase, 'phase_note', p.phase_note, 'phase_updated_at', p.phase_updated_at,
      'phase_updated_by', p.phase_updated_by,
      'context_md', left(p.context_md, c_body_max), 'goals_md', left(p.goals_md, c_body_max),
      'updated_at', p.updated_at),
    'truncated', to_jsonb(array_remove(array[
      case when char_length(p.context_md) > c_body_max then 'context_md' end,
      case when char_length(p.goals_md) > c_body_max then 'goals_md' end], null)),
    'open_tasks', v_counts,
    'top_tasks', v_top,
    'top_tasks_limit', c_top_max,
    'reports', v_reports,
    'reports_limit', c_reports_max
  );
end;
$$;

comment on function public.agent_project_get(text, uuid, text) is
  'service_role only, MCP project_get: needs project.read and (with a project) the project in the mandate. {ok, project, truncated, open_tasks, top_tasks ≤25, reports ≤20} or, without a project, {ok, projects}. Audited either way.';

-- 3. agent_task_list ---------------------------------------------------------------------------------------
-- The filter as its own function so the page and the total read the same rows. Never the inbox
-- (project_id is required), never deleted or archived tasks.
create or replace function public.agent_tasks_matching(
  p_project_id     uuid,
  p_status         text[],
  p_priority       text[],
  p_hitl           boolean,
  p_assignee       text,
  p_parent_task_id uuid,
  p_task_ids       uuid[],
  p_query          text,
  p_include_closed boolean
) returns setof public.tasks
language sql
stable
set search_path = ''
as $$
  select t.*
    from public.tasks t
   where t.project_id = p_project_id
     and t.deleted_at is null
     and t.archived_at is null
     and (p_status is null or t.status::text = any (p_status))
     and (p_status is not null or coalesce(p_include_closed, false)
          or t.status not in ('done', 'cancelled'))
     and (p_priority is null or t.priority::text = any (p_priority))
     and (p_hitl is null or t.is_ai_blocker = p_hitl)
     and (p_assignee is null or exists (select 1 from public.agents a
                                         where a.id = t.assignee_id and a.slug = p_assignee))
     and (p_parent_task_id is null or t.parent_task_id = p_parent_task_id)
     and (p_task_ids is null or t.id = any (p_task_ids))
     -- strpos, not LIKE: the query is a plain substring, % and _ mean nothing.
     and (p_query is null or strpos(lower(t.title), lower(p_query)) > 0);
$$;

comment on function public.agent_tasks_matching(uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean) is
  'Internal: the task_list filter (one project, live tasks only).';

create or replace function public.agent_task_list(
  p_key_hash       text,
  p_project_id     uuid,
  p_status         text[] default null,
  p_priority       text[] default null,
  p_hitl           boolean default null,
  p_assignee       text default null,
  p_parent_task_id uuid default null,
  p_task_ids       uuid[] default null,
  p_query          text default null,
  p_include_closed boolean default false,
  p_detail         boolean default false,
  p_limit          integer default null,
  p_offset         integer default 0,
  p_request_id     text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_body_max constant integer := 4000;
  v_auth   jsonb := public.mandate_authorize(p_key_hash, 'task.read', p_project_id);
  v_reason text;
  v_detail boolean := coalesce(p_detail, false);
  v_limit  integer := coalesce(p_limit, case when coalesce(p_detail, false) then 10 else 50 end);
  v_offset integer := coalesce(p_offset, 0);
  v_query  text := nullif(btrim(coalesce(p_query, '')), '');
  v_total  integer;
  v_tasks  jsonb;
  v_count  integer;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    v_reason := v_auth ->> 'reason';
  elsif p_status is not null and (cardinality(p_status) not between 1 and 7 or exists (
          select 1 from unnest(p_status) s
           where s is null or not (s = any (enum_range(null::public.task_status)::text[])))) then
    v_reason := 'invalid_status';
  elsif p_priority is not null and (cardinality(p_priority) not between 1 and 4 or exists (
          select 1 from unnest(p_priority) s
           where s is null or not (s = any (enum_range(null::public.task_priority)::text[])))) then
    v_reason := 'invalid_priority';
  elsif p_assignee is not null and char_length(p_assignee) not between 1 and 100 then
    v_reason := 'invalid_assignee';
  elsif p_task_ids is not null and (cardinality(p_task_ids) not between 1 and 50
                                     or array_position(p_task_ids, null) is not null) then
    v_reason := 'invalid_task_ids';
  elsif v_query is not null and char_length(v_query) > 100 then
    v_reason := 'invalid_query';
  elsif v_limit < 1 or v_limit > (case when v_detail then 10 else 100 end) then
    v_reason := 'invalid_limit';
  elsif v_offset < 0 or v_offset > 10000 then
    v_reason := 'invalid_offset';
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'task.list', 'refused', v_reason, p_project_id,
                               'project:' || coalesce(p_project_id::text, '?'), p_request_id);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  select count(*)::integer into v_total
    from public.agent_tasks_matching(p_project_id, p_status, p_priority, p_hitl, p_assignee,
                                     p_parent_task_id, p_task_ids, v_query, p_include_closed);

  -- HITL first, then priority (enum order: urgent < high < medium < low), then the nearest deadline.
  select coalesce(jsonb_agg(public.agent_task_json(to_jsonb(x.task), v_detail, c_body_max) order by x.rn),
                  '[]'::jsonb),
         count(*)::integer
    into v_tasks, v_count
    from (select t as task,
                 row_number() over (order by t.is_ai_blocker desc, t.priority, t.deadline_at nulls last,
                                             t.updated_at desc, t.id) as rn
            from public.agent_tasks_matching(p_project_id, p_status, p_priority, p_hitl, p_assignee,
                                             p_parent_task_id, p_task_ids, v_query, p_include_closed) t
           order by rn
           limit v_limit offset v_offset) x;

  perform public.agent_audit(v_auth, 'task.list', 'allowed', null, p_project_id,
                             'project:' || p_project_id, p_request_id,
                             jsonb_build_object('count', v_count, 'total', v_total,
                                                'offset', v_offset, 'detail', v_detail));

  return jsonb_build_object(
    'ok', true,
    'project_id', p_project_id,
    'tasks', v_tasks,
    'count', v_count,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'has_more', v_offset + v_count < v_total,
    'next_offset', case when v_offset + v_count < v_total then v_offset + v_count end,
    'body_max', case when v_detail then c_body_max end
  );
end;
$$;

comment on function public.agent_task_list(text, uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean, boolean, integer, integer, text) is
  'service_role only, MCP task_list: needs task.read on the project. Filters status/priority/hitl/assignee/parent/task_ids/query; open tasks unless include_closed or a status filter; limit ≤100 (≤10 with detail, bodies cut at 4000), offset ≤10000. Audited.';

-- 4. grants ------------------------------------------------------------------------------------------------
revoke all on function public.agent_mcp_session(text, text, boolean, text, text, inet)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_project_get(text, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_tasks_matching(uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_task_list(text, uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean, boolean, integer, integer, text)
  from public, anon, authenticated, service_role;

grant execute on function public.agent_mcp_session(text, text, boolean, text, text, inet) to service_role;
grant execute on function public.agent_project_get(text, uuid, text) to service_role;
grant execute on function public.agent_task_list(text, uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean, boolean, integer, integer, text)
  to service_role;
