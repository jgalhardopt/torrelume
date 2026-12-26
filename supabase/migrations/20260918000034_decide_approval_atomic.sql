-- ADR-0014 — atomic `approval.decide`.
--
-- Deciding an approval used to be two separate PostgREST writes (compare-and-set on the approval
-- row, then `tasks.is_ai_blocker = false`). A failure between them left the approval decided while
-- the task stayed blocked forever: the HITL card was gone (retry → 409) and the agent never
-- unblocked. This function performs the decision, the unblock and the audit event in one
-- transaction, exactly as `ingest_approval_request` (20260918000033) did for the create side.
--
-- `security definer` (it must write regardless of the caller's row access), so execute is revoked
-- from PUBLIC/anon/authenticated and granted only to service_role — the same discipline as
-- 000011 and 000033. A no-op decision (the row is not `pending` any more) returns
-- `{"decided": false}` instead of raising, so the caller can answer 409.

create or replace function public.decide_approval(
  p_approval_id uuid,
  p_decision public.approval_decision,
  p_answer_md text,
  p_decided_via public.decided_via,
  p_decided_at timestamptz,
  p_actor text,
  p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task_id uuid;
begin
  update public.approvals
     set decision = p_decision,
         answer_md = p_answer_md,
         decided_via = p_decided_via,
         decided_at = p_decided_at
   where id = p_approval_id
     and decision = 'pending'::public.approval_decision
  returning task_id into v_task_id;

  if v_task_id is null then
    return jsonb_build_object('decided', false);
  end if;

  update public.tasks
     set is_ai_blocker = false,
         status = 'todo'::public.task_status
   where id = v_task_id;

  insert into public.task_events (task_id, type, actor, payload)
  values (
    v_task_id,
    'approval.decided',
    p_actor,
    coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('approval_id', p_approval_id)
  );

  return jsonb_build_object(
    'decided', true,
    'task_id', v_task_id,
    'approval_id', p_approval_id,
    'decision', p_decision::text
  );
end;
$$;

revoke all on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb) from public;
revoke all on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb) from anon;
revoke all on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb) from authenticated;
grant execute on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb) to service_role;

comment on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb) is
  'Atomic approval decision: approve row + unblock task + audit event in one transaction. service_role only. See ADR-0014.';
