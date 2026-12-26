-- ADR-0012 (decision 4) — atomic `approval.request`.
--
-- `handleApprovalRequest` used to perform three to four separate PostgREST writes (task, approval,
-- created event, optional comment). A failure between them left a task with no approval and no
-- replay receipt, so a retry was answered `{ replayed: true }` with no `approval_id` — the HITL
-- request silently vanished. This function performs every insert in one transaction, and injects
-- the cross-references (`approval_id`, `hitl_task_id`) the caller cannot know before the inserts.
--
-- `security definer` (it must write regardless of the caller's row access), so execute is revoked
-- from PUBLIC/anon/authenticated and granted only to service_role — the same discipline as the
-- fix for `atlas_notify` in 000011.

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

  insert into public.approvals (task_id, question, options)
  values (v_task_id, p_question, coalesce(p_options, '[]'::jsonb))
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
  'Atomic ingest approval.request: task + approval + events in one transaction. service_role only. See ADR-0012.';
