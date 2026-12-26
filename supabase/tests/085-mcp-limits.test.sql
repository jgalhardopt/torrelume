-- What an agent may not do with a valid key: page the owner, or edit somebody else's work (046).
--   paging:  no urgent (create/update), approvals always high, ≤ 3 pending per mandate, ≤ 20 new
--            tasks per mandate per hour, no lowering the priority of a task the agent did not
--            create; atlas_notify fires from no MCP path but a HITL approval request (counted);
--   editing: no status change while a child approval is pending, no reopening what another closed,
--            edits only on tasks the agent created or is assigned to (others: comments only);
--            an approval blocks only the agent's own task, any status change on a closed task is a
--            reopen, no sub-task under a HITL task, new report versions only of the agent's own series.
begin;
set local search_path = tests, public, extensions;
select plan(86);
-- Only this file's audit rows: a database in use already holds refused and allowed rows of its own,
-- and audit_log can never be emptied.
select coalesce(max(id), 0) as audit0 from public.audit_log \gset

-- atlas_notify, replaced for this transaction only (rolled back with it) by a counter: every path
-- that would wake Atlas (tasks_atlas_monitor on insert, tasks_atlas_monitor_update) calls it.
create or replace function public.atlas_notify(payload jsonb)
returns void
language plpgsql
as $$
begin
  perform set_config('tests.atlas_calls',
    (coalesce(nullif(current_setting('tests.atlas_calls', true), ''), '0')::int + 1)::text, true);
end;
$$;
create or replace function tests.atlas_calls()
returns integer
language sql
as $$ select coalesce(nullif(current_setting('tests.atlas_calls', true), ''), '0')::int $$;

select tests.make_user('lim-admin@test.local', true) as admin_id \gset
select tests.make_agent('test-lim') as agent_id \gset
select tests.make_agent('test-lim-other') as other_id \gset
select tests.make_project('test-lim-a') as proj_a \gset
\set all_caps '{project.read,task.read,task.write,note.write,report.write,phase.write,approval.request}'
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], :'all_caps') as m \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], :'all_caps') as mc \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{task.write}') as mrate \gset
select tests.make_mandate(:'other_id', array[:'proj_a']::uuid[], :'all_caps') as mo \gset
select tests.sha256(tests.mint(:'m', :'admin_id')) as k \gset
select tests.sha256(tests.mint(:'mc', :'admin_id')) as kc \gset
select tests.sha256(tests.mint(:'mrate', :'admin_id')) as kr \gset
select tests.sha256(tests.mint(:'mo', :'admin_id')) as ko \gset

-- 0. the counter works ----------------------------------------------------------------------------------
insert into public.tasks (project_id, title, priority) values (:'proj_a', 'counter check', 'urgent');
select is(tests.atlas_calls(), 1, 'fixture: an urgent insert calls atlas_notify (the counter works)');
select set_config('tests.atlas_calls', '0', true) as _reset \gset

-- 1. no urgent ------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Page the owner', p_priority => 'urgent') ->> 'reason'$$, :'k', :'proj_a')),
  'urgent_not_allowed', 'task_create: urgent is refused');
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Own task', p_priority => 'high')::text$$, :'k', :'proj_a'))::jsonb
  ->> 'task_id') as t_own \gset
select ok(:'t_own' ~ '^[0-9a-f-]{36}$', 'task_create: high is fine');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "urgent"}') ->> 'reason'$$, :'k', :'t_own')),
  'urgent_not_allowed', 'task_update: urgent is refused');
select is((select priority::text from public.tasks where id = :'t_own'), 'high', 'task_update: priority unchanged');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "low"}') ->> 'ok'$$, :'k', :'t_own')), 'true',
  'task_update: an agent lowers the priority of its own task');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "urgent"}') ->> 'reason'$$, :'k', :'t_own')),
  'urgent_not_allowed', 'task_update: toggling back up to urgent is refused too');
select is(tests.atlas_calls(), 0, 'atlas_notify: no call from creating or updating tasks');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where reason = 'urgent_not_allowed' and actor_mandate_id = :'m'), 3,
          'every urgent attempt is a refused audit row');

-- 2. ≤ 20 new tasks per mandate per rolling hour ------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'rate 1', p_idempotency_key => 'rate-key-0001') ->> 'ok'$$,
  :'kr', :'proj_a')), 'true', 'rate: the first task of the hour');
select is((select count(*)::int from generate_series(2, 20) g
            where tests.value_as('service_role', format(
                    $$select public.agent_task_create(%L, %L, 'rate ' || %s) ->> 'ok'$$, :'kr', :'proj_a', g))
                  = 'true'), 19, 'rate: 20 in the hour pass');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'rate 21') ->> 'reason'$$, :'kr', :'proj_a')),
  'rate_task_create', 'rate: the 21st in the hour is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'rate 1', p_idempotency_key => 'rate-key-0001') ->> 'replayed'$$,
  :'kr', :'proj_a')), 'true', 'rate: a replay still answers (no new task)');
select is((select count(*)::int from public.tasks where metadata ->> 'mandate_id' = :'mrate'), 20,
          'rate: exactly 20 tasks exist for that mandate');
select is((select metadata ->> 'limit' from (select * from public.audit_log where id > :audit0) audit_log where reason = 'rate_task_create'), '20',
          'rate: the refusal is audited with the limit');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'other mandate') ->> 'ok'$$, :'k', :'proj_a')), 'true',
  'rate: per mandate (another mandate of the same agent is unaffected)');

-- 3. approvals: always high, ≤ 3 pending per mandate, the one path that reaches atlas_notify ---------------
select (tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q1', p_idempotency_key => 'appr-key-0001')::text$$,
  :'k', :'proj_a'))::jsonb ->> 'approval_id') as a1 \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q2') ->> 'ok'$$, :'k', :'proj_a')), 'true', 'approval 2');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q3') ->> 'ok'$$, :'k', :'proj_a')), 'true', 'approval 3');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q4') ->> 'reason'$$, :'k', :'proj_a')),
  'too_many_open_approvals', 'a 4th pending approval is refused');
select is(tests.atlas_calls(), 3, 'atlas_notify: exactly 3 calls, one per approval created');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q1', p_idempotency_key => 'appr-key-0001') ->> 'approval_id'$$,
  :'k', :'proj_a')), :'a1', 'a replay of an open approval still answers');
select is((select count(*)::int from public.tasks t join public.approvals ap on ap.task_id = t.id
            where t.project_id = :'proj_a' and t.priority = 'high' and t.is_ai_blocker), 3,
          'every HITL task is high');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Other agent asks') ->> 'ok'$$, :'ko', :'proj_a')), 'true',
  'the cap is per mandate (another agent''s mandate is not blocked)');
update public.approvals set decision = 'approved', decided_at = now(), decided_via = 'web' where id = :'a1';
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q5') ->> 'ok'$$, :'k', :'proj_a')), 'true',
  'once the owner answers one, the mandate may ask again');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q6') ->> 'reason'$$, :'k', :'proj_a')),
  'too_many_open_approvals', 'and is back at the cap');
update public.tasks set deleted_at = now()
 where id = (select ap.task_id from public.approvals ap join public.tasks t on t.id = ap.task_id
              where t.title = 'Q2');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q7') ->> 'ok'$$, :'k', :'proj_a')), 'true',
  'a HITL task the owner deleted frees its slot');

-- 4. edits only on the agent's own work ------------------------------------------------------------------------
insert into public.tasks (project_id, title, origin, source) values (:'proj_a', 'Task of the owner', 'ui', 'owner')
returning id as tj \gset
insert into public.tasks (project_id, title, status, origin, source)
values (:'proj_a', 'Cancelled by the owner', 'cancelled', 'ui', 'owner') returning id as tcx \gset
insert into public.tasks (project_id, title, origin, source, assignee_type, assignee_id)
values (:'proj_a', 'Assigned to the agent', 'ui', 'owner', 'ai', :'agent_id') returning id as tas \gset
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Other agent task')::text$$, :'ko', :'proj_a'))::jsonb
  ->> 'task_id') as tother \gset

select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"title": "Mine now"}') ->> 'reason'$$, :'k', :'tj')),
  'not_task_owner', 'the owner''s unassigned task: no title edit');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k', :'tj')),
  'not_task_owner', 'the owner''s unassigned task: no status edit');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "low"}') ->> 'reason'$$, :'k', :'tj')),
  'not_task_owner', 'the owner''s unassigned task: no priority edit');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, 'A note for the owner') ->> 'ok'$$, :'k', :'tj')), 'true',
  'the owner''s unassigned task: comments are fine');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "todo"}') ->> 'reason'$$, :'kr', :'tcx')),
  'not_task_owner', 'a task the owner cancelled cannot be un-cancelled');
select is((select status::text || ' ' || priority from public.tasks where id = :'tcx'), 'cancelled medium',
          'and stays cancelled');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"title": "x"}') ->> 'reason'$$, :'k', :'tother')),
  'not_task_owner', 'another agent''s task: no edit');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "in_progress", "title": "On it"}') ->> 'ok'$$, :'k', :'tas')),
  'true', 'a task assigned to the agent: status and title are fine');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "low"}') ->> 'reason'$$, :'k', :'tas')),
  'priority_lower_not_allowed', 'assigned, not created: no lowering its priority');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "high"}') ->> 'ok'$$, :'k', :'tas')), 'true',
  'assigned: raising it (not to urgent) is fine');
select is(tests.atlas_calls(), 6, 'atlas_notify: still only the 6 approval requests (3 + other agent + Q5 + Q7)');

-- 5. approval-gated work: no status change while an approval under it is pending -----------------------
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'deploy prod')::text$$, :'kc', :'proj_a'))::jsonb ->> 'task_id') as tw \gset
select (tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'May I deploy?', p_task_id => %L)::text$$, :'kc', :'proj_a', :'tw'))::jsonb
  ->> 'approval_id') as aw \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done", "result_md": "deployed"}') ->> 'reason'$$, :'kc', :'tw')),
  'awaiting_approval', 'the blocked task cannot be marked done while the approval is pending');
select is((select t.status::text || ' ' || ap.decision from public.tasks t, public.approvals ap
            where t.id = :'tw' and ap.id = :'aw'), 'todo pending', 'nothing moved');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"result_md": "plan ready"}') ->> 'ok'$$, :'kc', :'tw')), 'true',
  'non-status edits on it are fine');
update public.approvals set decision = 'approved', decided_at = now(), decided_via = 'web' where id = :'aw';
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'ok'$$, :'kc', :'tw')), 'true',
  'after the owner answers, the status moves');

-- 6. reopening: only the agent that closed it -------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "in_progress"}') ->> 'ok'$$, :'kc', :'tw')), 'true',
  'the agent reopens a task it closed itself');
update public.tasks set status = 'done' where id = :'t_own';
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "todo"}') ->> 'reason'$$, :'k', :'t_own')),
  'reopen_not_allowed', 'its own task, closed by someone else, does not reopen');
select is((select status::text from public.tasks where id = :'t_own'), 'done', 'and stays done');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"result_md": "follow-up notes"}') ->> 'ok'$$, :'k', :'t_own')), 'true',
  'a closed task''s other fields stay editable by its owner');

-- 7. other ways around the limits ------------------------------------------------------------------------
select count(*) as audit_before from (select * from public.audit_log where id > :audit0) audit_log \gset
select tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.tools_call', false, 'task_create', 'req-forged-1', '203.0.113.9')::text$$,
  tests.sha256('gsk_' || repeat('Z', 32)))) as _p1 \gset
select tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.ping', false, null, 'req-forged-2')::text$$,
  tests.sha256('gsk_' || repeat('Y', 32)))) as _p2 \gset
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log), :'audit_before'::int,
          'unknown keys write no audit row through the session check');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, null, '{"title": "pwn"}') ->> 'reason'$$, :'k')),
  'task_not_in_mandate', 'a null task id');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"assignee_id": null}') ->> 'reason'$$, :'k', :'t_own')),
  'invalid_patch', 'assignee_id is not patchable');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"source": "owner"}') ->> 'reason'$$, :'k', :'t_own')),
  'invalid_patch', 'source is not patchable');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"is_ai_blocker": false}') ->> 'reason'$$, :'k', :'t_own')),
  'invalid_patch', 'is_ai_blocker is not patchable');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, 'hi') ->> 'reason'$$, :'kr', :'t_own')),
  'capability_missing', 'task.write alone cannot comment');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 't', 'b') ->> 'reason'$$, :'kr', :'proj_a')),
  'capability_missing', 'task.write alone cannot attach a report');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'q') ->> 'reason'$$, :'kr', :'proj_a')),
  'capability_missing', 'task.write alone cannot ask for approval');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'kr', :'proj_a')),
  'capability_missing', 'task.write alone cannot move the phase');
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'same', p_idempotency_key => 'idem-key-0001')::text$$, :'k', :'proj_a'))::jsonb
  ->> 'task_id') as i1 \gset
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'same', p_idempotency_key => 'idem-key-0001')::text$$, :'kc', :'proj_a'))::jsonb
  ->> 'task_id') as i2 \gset
select isnt(:'i1'::text, :'i2'::text, 'idempotency keys are per mandate');

-- 7b. what an approval may block, and what counts as a reopen ---------------------------------------------
-- An approval may block only the agent's own work: another agent's task, or the owner's, is refused.
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Freeze it?', p_task_id => %L) ->> 'reason'$$, :'kc', :'proj_a', :'tother')),
  'not_task_owner', 'approval_request: cannot block another agent''s task');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Freeze it?', p_task_id => %L) ->> 'reason'$$, :'kc', :'proj_a', :'tj')),
  'not_task_owner', 'approval_request: cannot block the owner''s task');
select is((select count(*)::int from public.tasks c join public.approvals ap on ap.task_id = c.id
            where c.parent_task_id in (:'tother', :'tj')), 0, 'neither task has an approval under it');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Ship the assigned work?', p_task_id => %L) ->> 'ok'$$, :'kc', :'proj_a', :'tas')),
  'true', 'approval_request: a task assigned to the agent may be blocked');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "review"}') ->> 'ok'$$, :'ko', :'tother')),
  'true', 'the other agent still moves its own task (nothing froze it)');

-- The blocked task must be live work: not HITL, not archived, not deleted.
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Block on the question?', p_task_id => %L) ->> 'reason'$$,
  :'kc', :'proj_a', (select ap.task_id from public.approvals ap join public.tasks t on t.id = ap.task_id
                      where t.title = 'Q3'))),
  'task_is_hitl', 'approval_request: never blocked on a HITL task (even one the agent''s own request created)');
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'To be archived')::text$$, :'kc', :'proj_a'))::jsonb ->> 'task_id') as tarch \gset
update public.tasks set status = 'done', archived_at = now() where id = :'tarch';
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q?', p_task_id => %L) ->> 'reason'$$, :'kc', :'proj_a', :'tarch')),
  'task_not_in_mandate', 'approval_request: an archived task is refused like a missing one');
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'To be deleted')::text$$, :'kc', :'proj_a'))::jsonb ->> 'task_id') as tdel \gset
update public.tasks set deleted_at = now() where id = :'tdel';
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q?', p_task_id => %L) ->> 'reason'$$, :'kc', :'proj_a', :'tdel')),
  'task_not_in_mandate', 'approval_request: a soft-deleted task is refused like a missing one');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Q?', p_task_id => %L) ->> 'reason'$$, :'kc', :'proj_a', gen_random_uuid())),
  'task_not_in_mandate', 'approval_request: a missing task, same answer');
select is((select count(*)::int from public.tasks c join public.approvals ap on ap.task_id = c.id
            where c.parent_task_id in (:'tarch', :'tdel')), 0, 'no approval was created under them');

-- Any status change on a closed task reopens it: done → cancelled → anything, only by the last closer.
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Shared work', p_assignee => 'test-lim-other')::text$$, :'k', :'proj_a'))::jsonb
  ->> 'task_id') as tsh \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'ok'$$, :'k', :'tsh')), 'true',
  'the creator closes it');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "cancelled"}') ->> 'reason'$$, :'ko', :'tsh')),
  'reopen_not_allowed', 'the assignee (another agent) cannot turn done into cancelled');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "cancelled"}') ->> 'ok'$$, :'k', :'tsh')), 'true',
  'the agent that closed it may turn done into cancelled');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "todo"}') ->> 'reason'$$, :'ko', :'tsh')),
  'reopen_not_allowed', 'the other agent cannot reopen it (cancelled → todo)');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'ko', :'tsh')),
  'reopen_not_allowed', 'nor turn cancelled into done');
select is((select status::text from public.tasks where id = :'tsh'), 'cancelled', 'and it stays cancelled');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "todo"}') ->> 'ok'$$, :'k', :'tsh')), 'true',
  'the last closer reopens it');

-- No sub-task under a HITL task.
select (select ap.task_id from public.approvals ap join public.tasks t on t.id = ap.task_id
         where t.title = 'Q3') as hitl_q3 \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'child of HITL', p_parent_task_id => %L) ->> 'reason'$$,
  :'k', :'proj_a', :'hitl_q3')), 'parent_is_hitl', 'task_create: never under a HITL task');
select is((select count(*)::int from public.tasks where parent_task_id = :'hitl_q3'), 0, 'no child was created');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'child of own', p_parent_task_id => %L) ->> 'ok'$$,
  :'k', :'proj_a', :'tsh')), 'true', 'task_create: under an ordinary task is fine');

-- 7c. report series: an agent versions only its own --------------------------------------------------------
insert into public.reports (project_id, title, body_md, author_kind)
values (:'proj_a', 'the owner''s plan', '# plan', 'owner') returning id as rj, series_id as sj \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'My take', '# v2', p_series_id => %L) ->> 'reason'$$, :'k', :'proj_a', :'sj')),
  'not_series_owner', 'report_attach: never a new version of the owner''s report');
select is((select superseded_by from public.reports where id = :'rj'), null, 'the owner''s report stays current');
select (tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'Other agent review', '# v1')::text$$, :'ko', :'proj_a'))::jsonb
  ->> 'series_id') as so \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'Hijack', '# mine', p_series_id => %L) ->> 'reason'$$, :'k', :'proj_a', :'so')),
  'not_series_owner', 'report_attach: never a new version of another agent''s report');
select is((select count(*)::int || ' ' || bool_and(superseded_by is null) from public.reports where series_id = :'so'),
          '1 true', 'the other agent''s series is untouched');
select (tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'Own review', '# v1')::text$$, :'k', :'proj_a'))::jsonb
  ->> 'series_id') as sown \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{report.write}') as mnew \gset
select tests.sha256(tests.mint(:'mnew', :'admin_id')) as knew \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'Own review', '# v2', p_series_id => %L) ->> 'version'$$, :'knew', :'proj_a', :'sown')),
  '2', 'report_attach: the same agent under a newer mandate keeps versioning its own series');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log where reason = 'not_series_owner'), 2,
          'both refusals are on record');

-- 8. totals -----------------------------------------------------------------------------------------------------
select is(tests.atlas_calls(),
          (select count(*)::int from public.approvals ap
             join public.task_events e on e.task_id = ap.task_id and e.type = 'created'
            where e.payload ->> 'via' = 'mcp'),
          'atlas_notify fired exactly once per MCP approval request and from no other MCP call');
select is(tests.atlas_calls(), 8, 'which is 8 here (never more than 3 pending per mandate at a time)');
select is((select count(*)::int from public.tasks where origin = 'mcp' and priority = 'urgent'), 0,
          'no MCP task is urgent');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where actor_kind = 'agent' and outcome = 'refused'
              and reason in ('urgent_not_allowed', 'rate_task_create', 'too_many_open_approvals',
                             'not_task_owner', 'priority_lower_not_allowed', 'awaiting_approval',
                             'reopen_not_allowed', 'parent_is_hitl')), 20,
          'every new refusal is on record (3 urgent, 1 rate, 2 approvals, 7 owner, 1 lower, 1 awaiting, 4 reopen, 1 parent)');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'approval.request' and outcome = 'refused'
              and reason in ('task_is_hitl', 'task_not_in_mandate')), 4,
          'the four refused approval targets are on record');

select * from finish();
rollback;
