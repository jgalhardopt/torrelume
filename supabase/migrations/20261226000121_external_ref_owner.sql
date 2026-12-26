-- docs/02-API-CONTRACTS.md §1.2, §7 — one worker card, one owner.
--
-- `tasks.external_ref` names the Hermes kanban card (or an integration's
-- own id) a task stands for. Status updates look a task up by it, and the owner's answer to an
-- approval resumes the card it names, so whoever can put somebody else's card on a task of their own
-- receives both. The app checks who holds a ref before writing it, but that is a read followed by a
-- write: two calls can pass each other. This makes the database the authority.
--
-- 1. tasks_external_ref_guard: BEFORE INSERT, or UPDATE of external_ref / deleted_at. A ref that a
--    live task of another source already holds is refused with 23505 and the constraint name
--    `tasks_external_ref_live`, which the app answers as 409. A transaction advisory lock per ref
--    makes check-then-write atomic: the second of two racing calls waits, then sees the first row.
--
--    A trigger and not a partial unique index, for two reasons. An integration may reuse its own id
--    on purpose (`make:1234` on several tasks; lookups take the newest), and that keeps working:
--    same non-null `source`, no refusal. And an index cannot be created over duplicates an install
--    already has, so it would be missing exactly there; the trigger leaves old rows alone and guards
--    every new write everywhere.
--
--    Two tasks made in the app (source null) are two owners as far as a card is concerned.
--
--    Restoring a deleted task whose card has meanwhile gone to a live task keeps the restore and
--    drops the card from the restored row: undoing a delete must not fail, and must not steal.
--
-- 2. agent_task_create (MCP): refuses p_external_ref when a live task the agent neither created nor is
--    assigned to holds it (`external_ref_taken`), and reports the guard's refusal the same way. The
--    rest of the function is 046's, unchanged.
--
-- Duplicates that exist before this migration stay. To list them (read only):
--
--   select external_ref, count(*) as live_tasks, array_agg(id order by created_at desc) as task_ids,
--          array_agg(coalesce(source, '(app)') order by created_at desc) as sources
--     from public.tasks
--    where external_ref is not null and deleted_at is null
--    group by external_ref having count(*) > 1 order by count(*) desc;
--
-- Idempotent: `create or replace`, the trigger is dropped and created again.

-- 1. the guard --------------------------------------------------------------------------------------------
create or replace function public.tasks_external_ref_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.external_ref is null or new.deleted_at is not null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.external_ref is not distinct from old.external_ref
     and old.deleted_at is null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('torrelume.external_ref:' || new.external_ref, 0));

  if exists (select 1 from public.tasks t
              where t.external_ref = new.external_ref
                and t.id <> new.id
                and t.deleted_at is null
                and (t.source is null or new.source is null or t.source <> new.source)) then
    if tg_op = 'UPDATE' and new.external_ref is not distinct from old.external_ref then
      new.external_ref := null;  -- a restore: see the header
      return new;
    end if;
    raise exception 'duplicate key value violates unique constraint "tasks_external_ref_live"'
      using errcode = '23505', constraint = 'tasks_external_ref_live', table = 'tasks', schema = 'public',
            hint = 'A live task of another source already has this external_ref.';
  end if;
  return new;
end;
$$;

comment on function public.tasks_external_ref_guard() is
  'BEFORE INSERT / UPDATE OF external_ref, deleted_at on tasks: a ref held by a live task of another source is refused (23505, tasks_external_ref_live), race-safe per ref; the same non-null source may reuse its own; restoring a task drops a ref that was taken meanwhile.';

drop trigger if exists tasks_external_ref_guard on public.tasks;
create trigger tasks_external_ref_guard
  before insert or update of external_ref, deleted_at on public.tasks
  for each row execute function public.tasks_external_ref_guard();

revoke all on function public.tasks_external_ref_guard() from public, anon, authenticated, service_role;

-- 2. agent_task_create ---------------------------------------------------------------------------------------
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
  v_constraint text;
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
    -- The owner's HITL task is theirs; nothing hangs work under it.
    v_reason := 'parent_is_hitl';
  elsif v_ext is not null and exists (
          -- A card on somebody else's live task. Created or assigned, as in agent_task_update.
          select 1 from public.tasks t
           where t.external_ref = v_ext and t.deleted_at is null
             and not (t.origin = 'mcp' and t.source is not distinct from 'agent:' || (v_auth ->> 'agent_slug'))
             and not (t.assignee_id is not distinct from (v_auth ->> 'agent_id')::uuid
                      and t.assignee_type in ('ai', 'human'))) then
    v_reason := 'external_ref_taken';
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
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'tasks_external_ref_live' then
      -- The guard refused it: another source took the ref first, or holds it on a task this agent is
      -- assigned to but did not create. This call's task is rolled back.
      perform public.agent_audit(v_auth, 'task.create', 'refused', 'external_ref_taken', p_project_id,
                                 'project:' || p_project_id, p_request_id);
      return jsonb_build_object('ok', false, 'reason', 'external_ref_taken');
    end if;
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
  'service_role only, MCP task_create: task.write on the project. status todo, origin mcp, source agent:<slug>, never HITL, never urgent, ≤ 20 per mandate per hour; parent in the same project and not a HITL task; external_ref not held by a live task of somebody else (external_ref_taken); idempotency_key per mandate (agent_receipts). {ok, task_id, project_id, replayed} or {ok:false, reason}. Audited.';

revoke all on function public.agent_task_create(text, uuid, text, text, text, text, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.agent_task_create(text, uuid, text, text, text, text, uuid, text, text, text, text) to service_role;
