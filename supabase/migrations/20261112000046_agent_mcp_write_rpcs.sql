-- ADR-0021 D2, D3, D6 · ADR-0012 · docs/01-DATA-MODEL.md §9.14.10 · docs/02 §7
--
-- torrelume MCP server, part 4 of 4: the write RPCs.
--
--   function                 capability         does
--   agent_task_create        task.write         a task in a project of the mandate (origin mcp)
--   agent_task_update        task.write         status, priority, deadline, title, description, result
--   agent_task_comment       note.write         a task_events comment (ingest calls a comment a "note")
--   agent_attach_report      report.write       a report, or the next version of one in the same series
--   agent_request_approval   approval.request   a HITL task + pending approval via ingest_approval_request
--
-- Same shape as 045 and agent_set_phase: security definer, `search_path = ''`, key hash in,
-- mandate_authorize decides, one audit row per call (allowed or refused, with the reason), refusals
-- returned, EXECUTE for service_role only (why: 045 header).
--
-- What an agent can never do here, whatever its mandate: write a task outside its projects (a task
-- id from another project, a deleted one or one in the inbox all answer `task_not_in_mandate`, the
-- same as an id that never existed); move a task between projects (there is no project field to
-- patch); delete anything; touch a HITL task's fields or status (`task_is_hitl`: marking the owner's
-- approval task done would hide a pending decision); decide an approval (there is no path that
-- writes approvals.decision); point a report version at a series in another project.
--
-- Actor strings: tasks.source and task_events.actor are `agent:<slug>`, the form agent_set_phase
-- writes into projects.phase_updated_by; the status trigger (000004) reads it from `torrelume.actor`.
--
-- Agents do not page the owner, and that is enforced here, not only by the sentinel. `urgent` and
-- `is_ai_blocker` are what wake Atlas (tasks_atlas_monitor*, 000008/9), so through MCP:
--   * no `urgent`, on create or update (`urgent_not_allowed`); approval requests are always `high`;
--   * the only path that fires atlas_notify is a HITL approval request, and a mandate holds at most
--     3 pending ones (`too_many_open_approvals`);
--   * at most 20 new tasks per mandate per rolling hour (`rate_task_create`), replays excluded;
--   * an agent edits only the tasks it created or is assigned to (`not_task_owner`; anything else
--     takes comments only), never lowers the priority of a task it did not create
--     (`priority_lower_not_allowed`), never changes the status of work waiting on a pending
--     approval (`awaiting_approval`) and never reopens a task someone else closed
--     (`reopen_not_allowed`: any status change on a done/cancelled task, done ↔ cancelled included);
--   * an approval request names as its blocked task only a live task of the project
--     (`task_not_in_mandate` otherwise, deleted and archived included), never a HITL task
--     (`task_is_hitl`), and only one the agent created or is assigned (`not_task_owner`), so it
--     cannot freeze another agent's work behind a pending approval;
--   * no sub-task under a HITL task (`parent_is_hitl`).
-- The two caps take a per-mandate transaction advisory lock, so concurrent calls cannot both pass.

-- 1. agent_task_create ---------------------------------------------------------------------------------------
create or replace function public.agent_task_create(
  p_key_hash        text,
  p_project_id      uuid,
  p_title           text,
  p_description_md  text default null,
  p_priority        text default null,
  p_deadline_at     text default null,
  p_parent_task_id  uuid default null,
  p_assignee        text default null,
  p_external_ref    text default null,
  p_idempotency_key text default null,
  p_request_id      text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth     jsonb := public.mandate_authorize(p_key_hash, 'task.write', p_project_id);
  v_reason   text;
  v_title    text := btrim(coalesce(p_title, ''));
  v_desc     text := coalesce(p_description_md, '');
  v_priority text := coalesce(p_priority, 'medium');
  v_deadline timestamptz := public.agent_parse_ts(p_deadline_at);
  v_ext      text := nullif(btrim(coalesce(p_external_ref, '')), '');
  v_idem     text := p_idempotency_key;
  v_assignee public.agents%rowtype;
  v_mandate  uuid;
  v_actor    text;
  v_sha      text;
  v_replay   jsonb;
  v_task_id  uuid;
  v_result   jsonb;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    v_reason := v_auth ->> 'reason';
  elsif char_length(v_title) not between 1 and 200 then
    v_reason := 'invalid_title';
  elsif char_length(v_desc) > 20000 then
    v_reason := 'invalid_description';
  elsif not (v_priority = any (enum_range(null::public.task_priority)::text[])) then
    v_reason := 'invalid_priority';
  elsif v_priority = 'urgent' then
    v_reason := 'urgent_not_allowed';
  elsif p_deadline_at is not null and v_deadline is null then
    v_reason := 'invalid_deadline';
  elsif v_ext is not null and char_length(v_ext) > 200 then
    v_reason := 'invalid_external_ref';
  elsif v_idem is not null and char_length(v_idem) not between 8 and 128 then
    v_reason := 'invalid_idempotency_key';
  elsif p_assignee is not null and char_length(p_assignee) not between 1 and 100 then
    v_reason := 'invalid_assignee';
  elsif p_parent_task_id is not null and not exists (
          select 1 from public.tasks t
           where t.id = p_parent_task_id and t.project_id = p_project_id and t.deleted_at is null) then
    -- A parent in another project and a parent that does not exist get the same answer.
    v_reason := 'parent_not_in_project';
  elsif p_parent_task_id is not null and exists (
          select 1 from public.tasks t
           where t.id = p_parent_task_id
             and (t.is_ai_blocker or exists (select 1 from public.approvals ap where ap.task_id = t.id))) then
    -- A HITL task belongs to the owner; nothing hangs work under it.
    v_reason := 'parent_is_hitl';
  end if;

  if v_reason is null and p_assignee is not null then
    select * into v_assignee from public.agents a where a.slug = p_assignee and a.active;
    if not found then
      v_reason := 'unknown_assignee';
    end if;
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'task.create', 'refused', v_reason, p_project_id,
                               'project:' || coalesce(p_project_id::text, '?'), p_request_id);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  v_mandate := (v_auth ->> 'mandate_id')::uuid;
  v_actor := 'agent:' || (v_auth ->> 'agent_slug');
  v_sha := public.agent_sha256(jsonb_build_object(
    'project_id', p_project_id, 'title', v_title, 'description_md', v_desc, 'priority', v_priority,
    'deadline_at', v_deadline, 'parent_task_id', p_parent_task_id, 'assignee', p_assignee,
    'external_ref', v_ext));

  v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'task.create', v_sha);
  if v_replay is not null then
    perform public.agent_audit(v_auth, 'task.create',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', p_project_id,
                               coalesce('task:' || (v_replay ->> 'task_id'), 'project:' || p_project_id),
                               p_request_id, jsonb_build_object('replayed', true));
    return v_replay;
  end if;

  -- ≤ 20 new tasks per mandate per rolling hour (soft-deleted ones count: they were created). The
  -- lock makes count-then-insert atomic per mandate; replays above never reach it.
  perform pg_advisory_xact_lock(hashtextextended('torrelume.agent_task_create:' || v_mandate, 0));
  if (select count(*) from public.tasks t
       where t.origin = 'mcp' and t.metadata ->> 'mandate_id' = v_mandate::text
         and t.created_at > now() - interval '1 hour') >= 20 then
    perform public.agent_audit(v_auth, 'task.create', 'refused', 'rate_task_create', p_project_id,
                               'project:' || p_project_id, p_request_id,
                               jsonb_build_object('limit', 20, 'window', '1 hour'));
    return jsonb_build_object('ok', false, 'reason', 'rate_task_create');
  end if;

  begin
    insert into public.tasks (
      project_id, parent_task_id, title, description_md, status, priority, is_ai_blocker,
      assignee_type, assignee_id, origin, source, external_ref, deadline_at, metadata
    ) values (
      p_project_id, p_parent_task_id, v_title, v_desc, 'todo', v_priority::public.task_priority,
      -- HITL goes through approval_request (approval.request), never through a plain task.
      false,
      (case when v_assignee.id is null then 'unassigned'
            when v_assignee.kind = 'ai' then 'ai'
            else 'human' end)::public.assignee_type,
      v_assignee.id, 'mcp', v_actor, v_ext, v_deadline,
      jsonb_build_object('via', 'mcp', 'mandate_id', v_mandate)
    )
    returning id into v_task_id;

    insert into public.task_events (task_id, type, actor, payload)
    values (v_task_id, 'created', v_actor, jsonb_build_object(
      'via', 'mcp', 'mandate_id', v_mandate, 'idempotency_key', v_idem, 'input_sha256', v_sha,
      'priority', v_priority, 'request_id', p_request_id));

    v_result := jsonb_build_object('task_id', v_task_id, 'project_id', p_project_id);
    if v_idem is not null then
      insert into public.agent_receipts (mandate_id, idempotency_key, action, input_sha256, result)
      values (v_mandate, v_idem, 'task.create', v_sha, v_result);
    end if;
  exception when unique_violation then
    -- A concurrent call with the same key committed first; this one's task is rolled back.
    v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'task.create', v_sha);
    if v_replay is null then
      raise;
    end if;
    perform public.agent_audit(v_auth, 'task.create',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', p_project_id,
                               coalesce('task:' || (v_replay ->> 'task_id'), 'project:' || p_project_id),
                               p_request_id, jsonb_build_object('replayed', true));
    return v_replay;
  end;

  perform public.agent_audit(v_auth, 'task.create', 'allowed', null, p_project_id, 'task:' || v_task_id,
                             p_request_id, jsonb_build_object('replayed', false, 'priority', v_priority,
                                                              'parent_task_id', p_parent_task_id));
  return jsonb_build_object('ok', true) || v_result || jsonb_build_object('replayed', false);
end;
$$;

comment on function public.agent_task_create(text, uuid, text, text, text, text, uuid, text, text, text, text) is
  'service_role only, MCP task_create: task.write on the project. status todo, origin mcp, source agent:<slug>, never HITL, never urgent, ≤ 20 per mandate per hour; parent in the same project and not a HITL task; idempotency_key per mandate (agent_receipts). {ok, task_id, project_id, replayed} or {ok:false, reason}. Audited.';

-- 2. agent_task_update ---------------------------------------------------------------------------------------
-- p_patch is a JSON object so "clear the deadline" (null) and "leave it" (absent) differ. Keys:
-- status (not inbox), priority, deadline_at (ISO or null), title, description_md, result_md (or null).
--
-- Whose task: "created" = origin mcp and source = this agent (only agent_task_create writes that);
-- "assigned" = assignee_id is this mandate's agent. Any edit needs one of the two; a task that is
-- neither takes comments only (task_comment). Lowering priority needs "created". A status change is
-- refused while a child HITL task has a pending approval, and any status change on a done/cancelled
-- task (done ↔ cancelled included) only for the agent whose status event last closed it.
create or replace function public.agent_task_update(
  p_key_hash   text,
  p_task_id    uuid,
  p_patch      jsonb,
  p_request_id text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_fields     constant text[] := array['status', 'priority', 'deadline_at', 'title', 'description_md',
                                        'result_md'];
  c_writable   constant text[] := array['todo', 'in_progress', 'blocked', 'review', 'done', 'cancelled'];
  v_project    uuid;
  v_auth       jsonb;
  v_reason     text;
  t            public.tasks%rowtype;
  v_fields     text[];
  v_prev_actor text := current_setting('torrelume.actor', true);
  v_actor      text;
  v_agent      uuid;
begin
  -- Look the project up without a lock; lock only once the caller is known to be allowed.
  select tk.project_id into v_project from public.tasks tk where tk.id = p_task_id and tk.deleted_at is null;
  v_auth := public.mandate_authorize(p_key_hash, 'task.write', v_project);

  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    v_reason := case when v_auth ->> 'reason' = 'project_not_in_mandate' then 'task_not_in_mandate'
                     else v_auth ->> 'reason' end;
  else
    v_actor := 'agent:' || (v_auth ->> 'agent_slug');
    v_agent := (v_auth ->> 'agent_id')::uuid;
    select * into t from public.tasks tk where tk.id = p_task_id and tk.deleted_at is null for update;
    if not found or t.project_id is distinct from v_project then
      v_reason := 'task_not_in_mandate';
    elsif t.archived_at is not null then
      v_reason := 'task_archived';
    elsif t.is_ai_blocker or exists (select 1 from public.approvals ap where ap.task_id = t.id) then
      v_reason := 'task_is_hitl';
    elsif p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb
          or exists (select 1 from jsonb_object_keys(p_patch) k where not (k = any (c_fields))) then
      v_reason := 'invalid_patch';
    elsif p_patch ? 'status' and (jsonb_typeof(p_patch -> 'status') <> 'string'
                                  or not ((p_patch ->> 'status') = any (c_writable))) then
      v_reason := 'invalid_status';
    elsif p_patch ? 'priority' and (jsonb_typeof(p_patch -> 'priority') <> 'string'
          or not ((p_patch ->> 'priority') = any (enum_range(null::public.task_priority)::text[]))) then
      v_reason := 'invalid_priority';
    elsif p_patch ? 'deadline_at' and jsonb_typeof(p_patch -> 'deadline_at') <> 'null'
          and (jsonb_typeof(p_patch -> 'deadline_at') <> 'string'
               or public.agent_parse_ts(p_patch ->> 'deadline_at') is null) then
      v_reason := 'invalid_deadline';
    elsif p_patch ? 'title' and (jsonb_typeof(p_patch -> 'title') <> 'string'
                                 or char_length(btrim(p_patch ->> 'title')) not between 1 and 200) then
      v_reason := 'invalid_title';
    elsif p_patch ? 'description_md' and (jsonb_typeof(p_patch -> 'description_md') <> 'string'
                                          or char_length(p_patch ->> 'description_md') > 20000) then
      v_reason := 'invalid_description';
    elsif p_patch ? 'result_md' and jsonb_typeof(p_patch -> 'result_md') <> 'null'
          and (jsonb_typeof(p_patch -> 'result_md') <> 'string'
               or char_length(p_patch ->> 'result_md') > 50000) then
      v_reason := 'invalid_result';
    elsif p_patch ->> 'priority' = 'urgent' then
      v_reason := 'urgent_not_allowed';
    elsif not ((t.origin = 'mcp' and t.source = v_actor)
               or (t.assignee_id = v_agent and t.assignee_type in ('ai', 'human'))) then
      v_reason := 'not_task_owner';
    elsif p_patch ? 'priority' and not (t.origin = 'mcp' and t.source = v_actor)
          -- Enum order is urgent < high < medium < low: "greater" is a lower priority.
          and (p_patch ->> 'priority')::public.task_priority > t.priority then
      v_reason := 'priority_lower_not_allowed';
    elsif p_patch ? 'status' and (p_patch ->> 'status') <> t.status::text and exists (
            select 1 from public.tasks c join public.approvals ap on ap.task_id = c.id
             where c.parent_task_id = t.id and c.deleted_at is null and ap.decision = 'pending') then
      v_reason := 'awaiting_approval';
    elsif p_patch ? 'status' and t.status in ('done', 'cancelled')
          and (p_patch ->> 'status') <> t.status::text
          -- Any status change on a closed task reopens it (done ↔ cancelled included): only the
          -- agent whose status event last closed it may make it.
          and coalesce((select e.actor from public.task_events e
                         where e.task_id = t.id and e.type = 'status'
                           and e.payload ->> 'to' in ('done', 'cancelled')
                         order by e.id desc limit 1), '') <> v_actor then
      v_reason := 'reopen_not_allowed';
    end if;
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'task.update', 'refused', v_reason, v_project,
                               'task:' || coalesce(p_task_id::text, '?'), p_request_id,
                               case when jsonb_typeof(p_patch) = 'object'
                                    -- Agent-chosen key names: at most 10, each cut at 64, so the row
                                    -- always fits audit_log's metadata cap and is never lost.
                                    then jsonb_build_object('fields', (select coalesce(jsonb_agg(left(k, 64) order by k), '[]'::jsonb)
                                                                         from (select k from jsonb_object_keys(p_patch) k limit 10) ks))
                                    else '{}'::jsonb end);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  select array_agg(k order by k) into v_fields from jsonb_object_keys(p_patch) k;

  -- The status trigger (000004) attributes its `status` event to torrelume.actor.
  perform set_config('torrelume.actor', v_actor, true);
  update public.tasks
     set status = case when p_patch ? 'status' then (p_patch ->> 'status')::public.task_status else status end,
         priority = case when p_patch ? 'priority' then (p_patch ->> 'priority')::public.task_priority
                         else priority end,
         deadline_at = case when p_patch ? 'deadline_at' then public.agent_parse_ts(p_patch ->> 'deadline_at')
                            else deadline_at end,
         title = case when p_patch ? 'title' then btrim(p_patch ->> 'title') else title end,
         description_md = case when p_patch ? 'description_md' then p_patch ->> 'description_md'
                               else description_md end,
         result_md = case when p_patch ? 'result_md' then p_patch ->> 'result_md' else result_md end
   where id = p_task_id
  returning * into t;
  perform set_config('torrelume.actor', coalesce(v_prev_actor, ''), true);

  insert into public.task_events (task_id, type, actor, payload)
  values (t.id, 'update', v_actor, jsonb_build_object(
    'via', 'mcp', 'mandate_id', v_auth ->> 'mandate_id', 'fields', to_jsonb(v_fields),
    'status', case when p_patch ? 'status' then p_patch -> 'status' end,
    'priority', case when p_patch ? 'priority' then p_patch -> 'priority' end,
    'deadline_at', case when p_patch ? 'deadline_at' then to_jsonb(t.deadline_at) end,
    'has_result', p_patch ? 'result_md', 'request_id', p_request_id));

  perform public.agent_audit(v_auth, 'task.update', 'allowed', null, t.project_id, 'task:' || t.id,
                             p_request_id, jsonb_build_object('fields', to_jsonb(v_fields)));

  return jsonb_build_object('ok', true, 'task', public.agent_task_json(to_jsonb(t)), 'fields', to_jsonb(v_fields));
end;
$$;

comment on function public.agent_task_update(text, uuid, jsonb, text) is
  'service_role only, MCP task_update: task.write on the task''s project, and the task created by or assigned to this agent. Patch keys status (not inbox) / priority (never urgent; lowering only on its own tasks) / deadline_at / title / description_md / result_md; no project move, no delete, no HITL task, no status change while awaiting approval, no reopening what another closed. {ok, task, fields} or {ok:false, reason}. Audited.';

-- 3. agent_task_comment --------------------------------------------------------------------------------------
create or replace function public.agent_task_comment(
  p_key_hash        text,
  p_task_id         uuid,
  p_body_md         text,
  p_idempotency_key text default null,
  p_request_id      text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_project  uuid;
  v_archived timestamptz;
  v_auth     jsonb;
  v_reason   text;
  v_idem     text := p_idempotency_key;
  v_mandate  uuid;
  v_actor    text;
  v_sha      text;
  v_replay   jsonb;
  v_event_id bigint;
  v_result   jsonb;
begin
  select tk.project_id, tk.archived_at into v_project, v_archived
    from public.tasks tk where tk.id = p_task_id and tk.deleted_at is null;
  v_auth := public.mandate_authorize(p_key_hash, 'note.write', v_project);

  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    v_reason := case when v_auth ->> 'reason' = 'project_not_in_mandate' then 'task_not_in_mandate'
                     else v_auth ->> 'reason' end;
  elsif v_archived is not null then
    v_reason := 'task_archived';
  elsif p_body_md is null or char_length(btrim(p_body_md)) = 0 or char_length(p_body_md) > 20000 then
    v_reason := 'invalid_body';
  elsif v_idem is not null and char_length(v_idem) not between 8 and 128 then
    v_reason := 'invalid_idempotency_key';
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'task.comment', 'refused', v_reason, v_project,
                               'task:' || coalesce(p_task_id::text, '?'), p_request_id);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  v_mandate := (v_auth ->> 'mandate_id')::uuid;
  v_actor := 'agent:' || (v_auth ->> 'agent_slug');
  v_sha := public.agent_sha256(jsonb_build_object('task_id', p_task_id, 'body_md', p_body_md));

  v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'task.comment', v_sha);
  if v_replay is not null then
    perform public.agent_audit(v_auth, 'task.comment',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', v_project, 'task:' || p_task_id, p_request_id,
                               jsonb_build_object('replayed', true));
    return v_replay;
  end if;

  begin
    insert into public.task_events (task_id, type, actor, payload)
    values (p_task_id, 'comment', v_actor, jsonb_build_object(
      'via', 'mcp', 'note_md', p_body_md, 'mandate_id', v_mandate, 'idempotency_key', v_idem,
      'request_id', p_request_id))
    returning id into v_event_id;

    v_result := jsonb_build_object('task_id', p_task_id, 'event_id', v_event_id);
    if v_idem is not null then
      insert into public.agent_receipts (mandate_id, idempotency_key, action, input_sha256, result)
      values (v_mandate, v_idem, 'task.comment', v_sha, v_result);
    end if;
  exception when unique_violation then
    v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'task.comment', v_sha);
    if v_replay is null then
      raise;
    end if;
    perform public.agent_audit(v_auth, 'task.comment',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', v_project, 'task:' || p_task_id, p_request_id,
                               jsonb_build_object('replayed', true));
    return v_replay;
  end;

  perform public.agent_audit(v_auth, 'task.comment', 'allowed', null, v_project, 'task:' || p_task_id,
                             p_request_id, jsonb_build_object('replayed', false, 'event_id', v_event_id,
                                                              'chars', char_length(p_body_md)));
  return jsonb_build_object('ok', true) || v_result || jsonb_build_object('replayed', false);
end;
$$;

comment on function public.agent_task_comment(text, uuid, text, text, text) is
  'service_role only, MCP task_comment: note.write on the task''s project; a task_events comment (≤ 20 000 chars) by agent:<slug>; idempotency_key per mandate. {ok, task_id, event_id, replayed} or {ok:false, reason}. Audited.';

-- 4. agent_attach_report -------------------------------------------------------------------------------------
-- A new report (fresh series, version 1), or with p_series_id the next version of an existing series
-- in the same project written entirely by this agent (`not_series_owner` otherwise: the owner's reports
-- and other agents' are never versioned by an agent): version = max + 1, and the series' current
-- row(s) get superseded_by = the new id. The series rows are locked first, so two concurrent
-- versions serialise instead of colliding.
create or replace function public.agent_attach_report(
  p_key_hash        text,
  p_project_id      uuid,
  p_title           text,
  p_body_md         text,
  p_task_id         uuid default null,
  p_series_id       uuid default null,
  p_idempotency_key text default null,
  p_request_id      text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth       jsonb := public.mandate_authorize(p_key_hash, 'report.write', p_project_id);
  v_reason     text;
  v_title      text := btrim(coalesce(p_title, ''));
  v_idem       text := p_idempotency_key;
  v_mandate    uuid;
  v_sha        text;
  v_replay     jsonb;
  v_id         uuid;
  v_series     uuid;
  v_version    integer;
  v_supersedes uuid;
  v_result     jsonb;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    v_reason := v_auth ->> 'reason';
  elsif char_length(v_title) not between 1 and 200 then
    v_reason := 'invalid_title';
  elsif p_body_md is null or char_length(btrim(p_body_md)) = 0 or char_length(p_body_md) > 200000 then
    v_reason := 'invalid_body';
  elsif v_idem is not null and char_length(v_idem) not between 8 and 128 then
    v_reason := 'invalid_idempotency_key';
  elsif p_task_id is not null and not exists (
          select 1 from public.tasks t
           where t.id = p_task_id and t.project_id = p_project_id and t.deleted_at is null) then
    v_reason := 'task_not_in_project';
  end if;

  if v_reason is null and p_series_id is not null then
    -- Lock only this project's rows of the series: a caller never locks another project's reports.
    perform 1 from public.reports r
     where r.series_id = p_series_id and r.project_id = p_project_id
       for update;
    -- A series in another project (even partly) and one that does not exist get the same answer.
    if not found or exists (select 1 from public.reports r
                             where r.series_id = p_series_id and r.project_id <> p_project_id) then
      v_reason := 'series_not_in_project';
    -- Only the agent's own series: every version written by an agent, and by this one. By agent,
    -- not mandate, so a renewed mandate keeps its series; never the owner's report, never another
    -- agent's (a new version would mark theirs superseded and take the report over).
    elsif exists (select 1 from public.reports r
                   where r.series_id = p_series_id
                     and (r.author_kind <> 'agent'
                          or r.author_agent_id is distinct from (v_auth ->> 'agent_id')::uuid)) then
      v_reason := 'not_series_owner';
    end if;
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'report.attach', 'refused', v_reason, p_project_id,
                               'project:' || coalesce(p_project_id::text, '?'), p_request_id,
                               jsonb_build_object('series_id', p_series_id));
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  v_mandate := (v_auth ->> 'mandate_id')::uuid;
  v_sha := public.agent_sha256(jsonb_build_object(
    'project_id', p_project_id, 'title', v_title, 'body_sha256', public.agent_sha256(to_jsonb(p_body_md)),
    'task_id', p_task_id, 'series_id', p_series_id));

  v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'report.attach', v_sha);
  if v_replay is not null then
    perform public.agent_audit(v_auth, 'report.attach',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', p_project_id,
                               coalesce('report:' || (v_replay ->> 'report_id'), 'project:' || p_project_id),
                               p_request_id, jsonb_build_object('replayed', true));
    return v_replay;
  end if;

  begin
    if p_series_id is null then
      insert into public.reports (project_id, task_id, title, body_md, author_kind, author_agent_id,
                                  author_mandate_id)
      values (p_project_id, p_task_id, v_title, p_body_md, 'agent', (v_auth ->> 'agent_id')::uuid, v_mandate)
      returning id, series_id, version into v_id, v_series, v_version;
    else
      select r.id into v_supersedes
        from public.reports r
       where r.series_id = p_series_id and r.superseded_by is null
       order by r.version desc
       limit 1;
      select max(r.version) + 1 into v_version from public.reports r where r.series_id = p_series_id;
      v_series := p_series_id;

      insert into public.reports (series_id, version, project_id, task_id, title, body_md, author_kind,
                                  author_agent_id, author_mandate_id)
      values (v_series, v_version, p_project_id, p_task_id, v_title, p_body_md, 'agent',
              (v_auth ->> 'agent_id')::uuid, v_mandate)
      returning id into v_id;

      update public.reports
         set superseded_by = v_id
       where series_id = v_series and superseded_by is null and id <> v_id;
    end if;

    v_result := jsonb_build_object('report_id', v_id, 'series_id', v_series, 'version', v_version,
                                   'supersedes', v_supersedes, 'project_id', p_project_id);
    if v_idem is not null then
      insert into public.agent_receipts (mandate_id, idempotency_key, action, input_sha256, result)
      values (v_mandate, v_idem, 'report.attach', v_sha, v_result);
    end if;
  exception when unique_violation then
    v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'report.attach', v_sha);
    if v_replay is null then
      raise;
    end if;
    perform public.agent_audit(v_auth, 'report.attach',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', p_project_id,
                               coalesce('report:' || (v_replay ->> 'report_id'), 'project:' || p_project_id),
                               p_request_id, jsonb_build_object('replayed', true));
    return v_replay;
  end;

  perform public.agent_audit(v_auth, 'report.attach', 'allowed', null, p_project_id, 'report:' || v_id,
                             p_request_id, jsonb_build_object(
                               'replayed', false, 'series_id', v_series, 'version', v_version,
                               'supersedes', v_supersedes, 'task_id', p_task_id,
                               'chars', char_length(p_body_md)));
  return jsonb_build_object('ok', true) || v_result || jsonb_build_object('replayed', false);
end;
$$;

comment on function public.agent_attach_report(text, uuid, text, text, uuid, uuid, text, text) is
  'service_role only, MCP report_attach: report.write on the project. New series (version 1) or, with series_id, the next version of a series wholly in the same project and written only by this agent (not_series_owner otherwise; the old current row gets superseded_by). Body ≤ 200 000 chars; task_id must be in the project; idempotency_key per mandate. Audited.';

-- 5. agent_request_approval ----------------------------------------------------------------------------------
-- Reuses ingest_approval_request (000033, ADR-0012): HITL task (is_ai_blocker, assignee admin) +
-- pending approval + created event (+ a comment on the blocked task) in one transaction. The agent
-- asks; only the owner decides (decide_approval, 000034, is not reachable from here). Always `high`
-- (an agent never sends `urgent`), and at most 3 pending per mandate: this is the one MCP path that
-- reaches atlas_notify, so it is the one that is counted.
-- An earlier version of the function took p_priority; that signature is dropped so that only one is left.
drop function if exists public.agent_request_approval(text, uuid, text, text[], text, text, text, uuid, text, text);

create or replace function public.agent_request_approval(
  p_key_hash        text,
  p_project_id      uuid,
  p_question        text,
  p_options         text[] default null,
  p_context_md      text default null,
  p_deadline_at     text default null,
  p_task_id         uuid default null,
  p_idempotency_key text default null,
  p_request_id      text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth     jsonb := public.mandate_authorize(p_key_hash, 'approval.request', p_project_id);
  v_reason   text;
  v_question text := btrim(coalesce(p_question, ''));
  v_options  text[];
  v_context  text := coalesce(p_context_md, '');
  c_priority constant text := 'high';
  c_open_max constant integer := 3;
  v_deadline timestamptz := public.agent_parse_ts(p_deadline_at);
  v_idem     text := p_idempotency_key;
  v_flat     text;
  v_title    text;
  v_mandate  uuid;
  v_actor    text;
  v_sha      text;
  v_replay   jsonb;
  v_ids      jsonb;
  v_result   jsonb;
begin
  select array_agg(btrim(o) order by n) into v_options
    from unnest(coalesce(p_options, array['approve', 'reject'])) with ordinality as u(o, n);

  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    v_reason := v_auth ->> 'reason';
  elsif char_length(v_question) not between 1 and 4000 then
    v_reason := 'invalid_question';
  elsif coalesce(cardinality(v_options), 0) not between 1 and 6
        or exists (select 1 from unnest(v_options) o where o is null or char_length(o) not between 1 and 60)
        or (select count(distinct o) from unnest(v_options) o) <> cardinality(v_options) then
    v_reason := 'invalid_options';
  elsif char_length(v_context) > 20000 then
    v_reason := 'invalid_context';
  elsif p_deadline_at is not null and v_deadline is null then
    v_reason := 'invalid_deadline';
  elsif v_idem is not null and char_length(v_idem) not between 8 and 128 then
    v_reason := 'invalid_idempotency_key';
  elsif p_task_id is not null and not exists (
          select 1 from public.tasks t
           where t.id = p_task_id and t.project_id = p_project_id
             and t.deleted_at is null and t.archived_at is null) then
    -- Missing, deleted, archived or in another project: one answer, as in agent_task_update, so the
    -- blocked task cannot be used to probe what exists.
    v_reason := 'task_not_in_mandate';
  elsif p_task_id is not null and exists (
          select 1 from public.tasks t
           where t.id = p_task_id
             and (t.is_ai_blocker or exists (select 1 from public.approvals ap where ap.task_id = t.id))) then
    -- A HITL task is the owner's question, not the agent's work: nothing is blocked on it.
    v_reason := 'task_is_hitl';
  elsif p_task_id is not null and not exists (
          -- The same ownership test as agent_task_update: a pending approval under a task freezes
          -- its status (awaiting_approval), so an agent may only block work that is its own.
          select 1 from public.tasks t
           where t.id = p_task_id
             and ((t.origin = 'mcp' and t.source = 'agent:' || (v_auth ->> 'agent_slug'))
                  or (t.assignee_id = (v_auth ->> 'agent_id')::uuid and t.assignee_type in ('ai', 'human')))) then
    v_reason := 'not_task_owner';
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'approval.request', 'refused', v_reason, p_project_id,
                               'project:' || coalesce(p_project_id::text, '?'), p_request_id);
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  v_mandate := (v_auth ->> 'mandate_id')::uuid;
  v_actor := 'agent:' || (v_auth ->> 'agent_slug');
  v_sha := public.agent_sha256(jsonb_build_object(
    'project_id', p_project_id, 'question', v_question, 'options', to_jsonb(v_options),
    'context_md', v_context, 'deadline_at', v_deadline, 'task_id', p_task_id));

  v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'approval.request', v_sha);
  if v_replay is not null then
    perform public.agent_audit(v_auth, 'approval.request',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', p_project_id,
                               coalesce('approval:' || (v_replay ->> 'approval_id'), 'project:' || p_project_id),
                               p_request_id, jsonb_build_object('replayed', true));
    return v_replay;
  end if;

  -- ≤ 3 pending approvals per mandate (HITL tasks the owner deleted do not count). Attributed through the
  -- created event this function writes; the lock makes count-then-insert atomic per mandate.
  perform pg_advisory_xact_lock(hashtextextended('torrelume.agent_request_approval:' || v_mandate, 0));
  if (select count(*)
        from public.approvals ap
        join public.tasks t on t.id = ap.task_id and t.deleted_at is null
        join public.task_events e on e.task_id = ap.task_id and e.type = 'created'
       where ap.decision = 'pending'
         and e.payload ->> 'via' = 'mcp'
         and e.payload ->> 'mandate_id' = v_mandate::text) >= c_open_max then
    perform public.agent_audit(v_auth, 'approval.request', 'refused', 'too_many_open_approvals',
                               p_project_id, 'project:' || p_project_id, p_request_id,
                               jsonb_build_object('limit', c_open_max));
    return jsonb_build_object('ok', false, 'reason', 'too_many_open_approvals');
  end if;

  -- tasks.title is ≤ 200; the full question lives on the approval row (same as ingest).
  v_flat := regexp_replace(v_question, '\s+', ' ', 'g');
  v_title := case when char_length(v_flat) <= 200 then v_flat else left(v_flat, 199) || '…' end;

  begin
    v_ids := public.ingest_approval_request(
      jsonb_build_object(
        'project_id', p_project_id, 'parent_task_id', p_task_id, 'title', v_title,
        'description_md', v_context, 'status', 'todo', 'priority', c_priority, 'is_ai_blocker', true,
        'assignee_type', 'admin', 'origin', 'mcp', 'source', v_actor, 'deadline_at', v_deadline),
      v_question,
      to_jsonb(v_options),
      v_actor,
      jsonb_build_object('via', 'mcp', 'mandate_id', v_mandate, 'idempotency_key', v_idem,
                         'input_sha256', v_sha, 'options', to_jsonb(v_options),
                         'blocked_task_id', p_task_id, 'request_id', p_request_id),
      p_task_id,
      v_actor,
      jsonb_build_object('via', 'mcp', 'question', v_question));

    v_result := jsonb_build_object('task_id', v_ids ->> 'task_id', 'approval_id', v_ids ->> 'approval_id',
                                   'project_id', p_project_id);
    if v_idem is not null then
      insert into public.agent_receipts (mandate_id, idempotency_key, action, input_sha256, result)
      values (v_mandate, v_idem, 'approval.request', v_sha, v_result);
    end if;
  exception when unique_violation then
    v_replay := public.agent_receipt_replay(v_mandate, v_idem, 'approval.request', v_sha);
    if v_replay is null then
      raise;
    end if;
    perform public.agent_audit(v_auth, 'approval.request',
                               case when (v_replay ->> 'ok')::boolean then 'allowed' else 'refused' end::public.audit_outcome,
                               v_replay ->> 'reason', p_project_id,
                               coalesce('approval:' || (v_replay ->> 'approval_id'), 'project:' || p_project_id),
                               p_request_id, jsonb_build_object('replayed', true));
    return v_replay;
  end;

  perform public.agent_audit(v_auth, 'approval.request', 'allowed', null, p_project_id,
                             'approval:' || (v_ids ->> 'approval_id'), p_request_id,
                             jsonb_build_object('replayed', false, 'task_id', v_ids ->> 'task_id',
                                                'blocked_task_id', p_task_id, 'priority', c_priority,
                                                'options', cardinality(v_options)));
  return jsonb_build_object('ok', true) || v_result
         || jsonb_build_object('decision', 'pending', 'replayed', false);
end;
$$;

comment on function public.agent_request_approval(text, uuid, text, text[], text, text, uuid, text, text) is
  'service_role only, MCP approval_request: approval.request on the project. HITL task (always high) + pending approval through ingest_approval_request; ≤ 3 pending per mandate; question ≤ 4000, 1–6 distinct options ≤ 60, blocked task live in the same project, not HITL, created by or assigned to this agent; idempotency_key per mandate. Never decides. Audited.';

-- 6. index for the hourly create cap --------------------------------------------------------------------------
create index if not exists tasks_mcp_mandate_created_idx
  on public.tasks ((metadata ->> 'mandate_id'), created_at)
  where origin = 'mcp';

-- 7. grants ----------------------------------------------------------------------------------------------------
revoke all on function public.agent_task_create(text, uuid, text, text, text, text, uuid, text, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_task_update(text, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_task_comment(text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_attach_report(text, uuid, text, text, uuid, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_request_approval(text, uuid, text, text[], text, text, uuid, text, text)
  from public, anon, authenticated, service_role;

grant execute on function public.agent_task_create(text, uuid, text, text, text, text, uuid, text, text, text, text)
  to service_role;
grant execute on function public.agent_task_update(text, uuid, jsonb, text) to service_role;
grant execute on function public.agent_task_comment(text, uuid, text, text, text) to service_role;
grant execute on function public.agent_attach_report(text, uuid, text, text, uuid, uuid, text, text)
  to service_role;
grant execute on function public.agent_request_approval(text, uuid, text, text[], text, text, uuid, text, text)
  to service_role;
