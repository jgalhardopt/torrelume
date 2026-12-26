-- docs/02-API-CONTRACTS.md §1.2 — two scopes for global keys, and who asked for an approval.
--
-- 1. `approvals:decide`. `POST /api/agent/tasks/:id/approve` used to need only `agent:act`, so
--    an agent that could file a request (`ingest`) could also approve it. Deciding is now a scope of
--    its own, never pre-selected for a new key. Every live global key that holds `agent:act` today
--    gets it here, so an install that relays spoken approvals through its assistant keeps working.
--
-- 2. `tasks:any`. An `ingest` key may change, comment on or block only a task it created or a
--    task its own agent is assigned to. `tasks:any` lifts that limit, for a key that keeps other
--    agents' tasks up to date (a status sync, a reviewer). Every live global key that holds `ingest`
--    today gets it here, so no running integration breaks; take it away from the keys that do not
--    need it (docs/02 §1.2).
--
-- 3. `approvals.requested_by_key_id` and `requested_by_agent_id`. A key may never decide a request it
--    filed. `tasks.source` holds only the key's name, which is free text, not unique, and changes
--    when a key is replaced; the ids say it exactly. The app compares all three, so a request filed
--    before this migration (both ids null) is still covered by its name.
--    `ingest_approval_request` reads the two ids from the `p_task` object it already takes: same
--    signature, and a caller that does not send them (the MCP path, whose source is
--    `agent:<slug>`; an app from before this migration) stores null.
--
-- Scopes are text values in api_keys.scopes (docs/01 §3); an app that does not know one ignores it,
-- so this can be applied before the new app is running.
--
-- Idempotent: `add column if not exists`, `create or replace`, grants that skip keys already holding
-- the scope (a re-run writes no audit row).

-- 1. who asked ------------------------------------------------------------------------------------------
alter table public.approvals
  add column if not exists requested_by_key_id uuid references public.api_keys (id) on delete set null;
alter table public.approvals
  add column if not exists requested_by_agent_id uuid references public.agents (id) on delete set null;

comment on column public.approvals.requested_by_key_id is
  'The API key that filed the request through ingest; that key may not decide it. Null: filed in the app, over MCP (see tasks.source) or before this column existed.';
comment on column public.approvals.requested_by_agent_id is
  'The agent of that key (api_keys.agent_id, or the agent its name stands for); no key of the same agent may decide the request.';

create or replace function public.ingest_approval_request(
  p_task jsonb,
  p_question text,
  p_options jsonb,
  p_created_actor text,
  p_created_payload jsonb,
  p_blocked_task_id uuid,
  p_blocked_actor text,
  p_blocked_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task_id uuid;
  v_approval_id uuid;
begin
  insert into public.tasks (
    project_id, parent_task_id, title, description_md, status, priority, is_ai_blocker,
    assignee_type, assignee_id, origin, source, external_ref, idempotency_key, deadline_at
  ) values (
    nullif(p_task->>'project_id', '')::uuid,
    nullif(p_task->>'parent_task_id', '')::uuid,
    p_task->>'title',
    coalesce(p_task->>'description_md', ''),
    coalesce((p_task->>'status')::public.task_status, 'inbox'::public.task_status),
    coalesce((p_task->>'priority')::public.task_priority, 'high'::public.task_priority),
    coalesce((p_task->>'is_ai_blocker')::boolean, true),
    coalesce((p_task->>'assignee_type')::public.assignee_type, 'admin'::public.assignee_type),
    nullif(p_task->>'assignee_id', '')::uuid,
    coalesce((p_task->>'origin')::public.task_origin, 'webhook'::public.task_origin),
    p_task->>'source',
    p_task->>'external_ref',
    p_task->>'idempotency_key',
    nullif(p_task->>'deadline_at', '')::timestamptz
  )
  returning id into v_task_id;

  insert into public.approvals (task_id, question, options, requested_by_key_id, requested_by_agent_id)
  values (v_task_id, p_question, coalesce(p_options, '[]'::jsonb),
          nullif(p_task->>'requested_by_key_id', '')::uuid,
          nullif(p_task->>'requested_by_agent_id', '')::uuid)
  returning id into v_approval_id;

  insert into public.task_events (task_id, type, actor, payload)
  values (
    v_task_id,
    'created',
    p_created_actor,
    coalesce(p_created_payload, '{}'::jsonb) || jsonb_build_object('approval_id', v_approval_id)
  );

  if p_blocked_task_id is not null then
    insert into public.task_events (task_id, type, actor, payload)
    values (
      p_blocked_task_id,
      'comment',
      p_blocked_actor,
      coalesce(p_blocked_payload, '{}'::jsonb)
        || jsonb_build_object('approval_id', v_approval_id, 'hitl_task_id', v_task_id)
    );
  end if;

  return jsonb_build_object('task_id', v_task_id, 'approval_id', v_approval_id);
end;
$$;

revoke all on function public.ingest_approval_request(jsonb, text, jsonb, text, jsonb, uuid, text, jsonb) from public;
revoke all on function public.ingest_approval_request(jsonb, text, jsonb, text, jsonb, uuid, text, jsonb) from anon;
revoke all on function public.ingest_approval_request(jsonb, text, jsonb, text, jsonb, uuid, text, jsonb) from authenticated;
grant execute on function public.ingest_approval_request(jsonb, text, jsonb, text, jsonb, uuid, text, jsonb) to service_role;

comment on function public.ingest_approval_request(jsonb, text, jsonb, text, jsonb, uuid, text, jsonb) is
  'Atomic approval.request (ADR-0012): task + approval (with the ids of the key and agent that asked, from p_task) + events in one transaction. service_role only.';

-- 2. the scopes, for the keys that work today ------------------------------------------------------------
-- A revoked key and a mandate key (which never holds a scope, 039) are left alone; a suspended one is
-- included, so resuming it brings back what it could do. One audit row per key.
do $$
declare
  k     record;
  v_add text[];
begin
  for k in
    select id, key_prefix, scopes from public.api_keys
     where mandate_id is null and revoked_at is null
       and (('agent:act' = any (scopes) and not 'approvals:decide' = any (scopes))
            or ('ingest' = any (scopes) and not 'tasks:any' = any (scopes)))
     order by created_at, id
     for update
  loop
    v_add := '{}';
    if 'agent:act' = any (k.scopes) and not 'approvals:decide' = any (k.scopes) then
      v_add := v_add || 'approvals:decide'::text;
    end if;
    if 'ingest' = any (k.scopes) and not 'tasks:any' = any (k.scopes) then
      v_add := v_add || 'tasks:any'::text;
    end if;

    update public.api_keys set scopes = k.scopes || v_add where id = k.id;

    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values ('system', 'api_key.scopes_added', 'api_key:' || k.id, 'allowed',
            jsonb_build_object('key_prefix', k.key_prefix, 'added', to_jsonb(v_add), 'by', 'migration'));
  end loop;
end $$;
