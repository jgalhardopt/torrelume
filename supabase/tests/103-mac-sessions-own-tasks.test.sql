-- 089 — the owner's own Claude Code sessions (a mac_sessions mandate of a human agent) may edit the
-- owner's own app tasks, assigned to them or to nobody, in the mandate's projects; nothing else moves:
-- other origins, other assignees, other projects, other roles and ai agents keep `not_task_owner`;
-- urgent, HITL and reopening someone else's close stay refused.
begin;
set local search_path = tests, public, extensions;
select plan(19);

select tests.make_user('mac-own-admin@test.local', true) as admin_id \gset
insert into public.agents (slug, name, kind) values ('test-owner-own', 'Test Alex', 'human') returning id as owner_id \gset
select tests.make_agent('test-own-ai') as ai_id \gset
select tests.make_agent('test-own-worker') as worker_id \gset
select tests.make_project('test-own-a') as proj_a \gset
select tests.make_project('test-own-b') as proj_b \gset

-- The owner's sessions on A; the same template for an ai agent on A; a builder of the owner on A.
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'owner_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{task.read,task.write,note.write}',
        '{claude-opus-5-6}') returning id as m_own \gset
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'ai_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{task.read,task.write}',
        '{claude-opus-5-6}') returning id as m_ai \gset
select tests.make_mandate(:'owner_id', array[:'proj_a']::uuid[], '{task.read,task.write}') as m_builder \gset
select tests.sha256(tests.mint(:'m_own', :'admin_id')) as k_own \gset
select tests.sha256(tests.mint(:'m_ai', :'admin_id')) as k_ai \gset
select tests.sha256(tests.mint(:'m_builder', :'admin_id')) as k_builder \gset

-- The owner's tasks made in the app (origin ui): unassigned, on them (admin); and the ones that stay out.
insert into public.tasks (project_id, title, priority) values (:'proj_a', 'mine unassigned', 'high')
returning id as t_free \gset
insert into public.tasks (project_id, title, assignee_type) values (:'proj_a', 'mine on admin', 'admin')
returning id as t_admin \gset
insert into public.tasks (project_id, title, assignee_type, assignee_id)
values (:'proj_a', 'on a worker', 'ai', :'worker_id') returning id as t_worker \gset
insert into public.tasks (project_id, title, origin, source) values (:'proj_a', 'from hermes', 'hermes', 'hermes:dev')
returning id as t_hermes \gset
insert into public.tasks (project_id, title, origin, source) values (:'proj_a', 'from atlas', 'webhook', 'atlas')
returning id as t_webhook \gset
insert into public.tasks (project_id, title) values (:'proj_b', 'mine on B') returning id as t_b \gset
insert into public.tasks (project_id, title, is_ai_blocker) values (:'proj_a', 'a HITL', true)
returning id as t_hitl \gset
insert into public.tasks (project_id, title, status) values (:'proj_a', 'closed by the owner', 'done')
returning id as t_closed \gset

select is((select origin::text || ' ' || assignee_type::text from public.tasks where id = :'t_free'), 'ui unassigned',
          'fixture: a task made in the app is origin ui, unassigned');

-- allowed -----------------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "in_progress"}') -> 'task' ->> 'status'$$, :'k_own', :'t_free')),
  'in_progress', 'own session: moves the owner''s unassigned app task');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done", "result_md": "feito"}') -> 'task' ->> 'status'$$,
  :'k_own', :'t_admin')), 'done', 'own session: closes the owner''s task assigned to them');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "low"}') -> 'task' ->> 'priority'$$, :'k_own', :'t_free')),
  'low', 'own session: may lower the priority of the owner''s own task');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"title": "mine, renamed"}') ->> 'ok'$$, :'k_own', :'t_free')),
  'true', 'own session: renames it');
select is((select actor from public.task_events where task_id = :'t_free' and type = 'update' order by id desc limit 1),
          'agent:test-owner-own', 'and the change is attributed to the session''s agent');
select ok(exists (select 1 from public.audit_log where action = 'task.update' and outcome = 'allowed'
                   and resource = 'task:' || :'t_free'), 'and audited as allowed');

-- still refused -------------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_own', :'t_worker')),
  'not_task_owner', 'own session: a task assigned to another agent stays theirs');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_own', :'t_hermes')),
  'not_task_owner', 'own session: Hermes'' work stays Hermes''');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_own', :'t_webhook')),
  'not_task_owner', 'own session: a webhook (Atlas) task stays out');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_own', :'t_b')),
  'task_not_in_mandate', 'own session: a project outside the mandate stays out');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"priority": "urgent"}') ->> 'reason'$$, :'k_own', :'t_admin')),
  'urgent_not_allowed', 'own session: never urgent');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_own', :'t_hitl')),
  'task_is_hitl', 'own session: never a HITL task');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "todo"}') ->> 'reason'$$, :'k_own', :'t_closed')),
  'reopen_not_allowed', 'own session: never reopens a task someone else closed');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "todo"}') -> 'task' ->> 'status'$$, :'k_own', :'t_admin')),
  'todo', 'own session: may reopen what it closed itself');

-- other mandates are unchanged ------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_ai', :'t_free')),
  'not_task_owner', 'the mac_sessions template on an ai agent does not own the owner''s tasks');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k_builder', :'t_free')),
  'not_task_owner', 'a builder mandate, even of the human agent, does not own them');
select is((select count(*)::int from public.audit_log where action = 'task.update' and outcome = 'refused'
            and reason = 'not_task_owner' and resource in ('task:' || :'t_worker', 'task:' || :'t_hermes',
                                                        'task:' || :'t_webhook', 'task:' || :'t_free')),
          5, 'every not_task_owner refusal is on record');
select is(tests.value_as('anon', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}')::text$$, :'k_own', :'t_free')) like 'ERROR%', true,
  'grants unchanged: anon cannot call it');

select * from finish();
rollback;
