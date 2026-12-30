-- ADR-0032 D7 — the owner's own coding sessions act on the owner's words, not on a colleague's.
--
-- 089 lets a `mac_sessions` mandate of the owner change the tasks made in the app that are assigned to the owner or to
-- nobody, and any mandate the tasks assigned to its agent or made by it. "Made in the app" meant "written by the owner"
-- while nobody else could sign in. Now `tasks.edited_by` (161) says when another person wrote the text or assigned the
-- task; such a session then gets `not_task_owner`, whichever way it came to the task. So does any other agent for a task
-- it made itself; one that the owner assigned to it stays open to it. When the owner rewrites the description or
-- accepts the text, the mark goes.
--
-- The function is 089's, with that condition added (marked 162). Idempotent.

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
  -- 089: a mac_sessions mandate of a human agent = the owner's own Claude Code sessions.
  v_own        boolean := false;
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
    select coalesce(m.role = 'mac_sessions' and ag.kind = 'human', false) into v_own
      from public.mandates m join public.agents ag on ag.id = m.agent_id
     where m.id = (v_auth ->> 'mandate_id')::uuid;
    v_own := coalesce(v_own, false);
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
    -- 162: another person's words are in it. Only the owner can assign a task to an AI agent, and nobody else changes
    -- its text while it is assigned so, which is why that one case stays open.
    elsif t.edited_by is not null
          and (v_own or t.assignee_type <> 'ai' or t.assignee_id is distinct from v_agent) then
      v_reason := 'not_task_owner';
    elsif not ((t.origin = 'mcp' and t.source = v_actor)
               or (t.assignee_id = v_agent and t.assignee_type in ('ai', 'human'))
               -- 089: the owner's own sessions also own the tasks the owner made in the app, assigned to the
               -- owner or to nobody.
               or (v_own and t.origin = 'ui' and t.assignee_type in ('admin', 'unassigned'))) then
      v_reason := 'not_task_owner';
    elsif p_patch ? 'priority' and not (t.origin = 'mcp' and t.source = v_actor) and not v_own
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

-- Same grants as 046 (create or replace keeps them; restated so this file stands on its own).
revoke all on function public.agent_task_update(text, uuid, jsonb, text)
  from public, anon, authenticated, service_role;
grant execute on function public.agent_task_update(text, uuid, jsonb, text) to service_role;
