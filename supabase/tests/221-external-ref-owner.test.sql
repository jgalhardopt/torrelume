-- Migration 20261226000121: one worker card, one owner. The guard on tasks.external_ref refuses a
-- ref a live task of another source holds (23505, tasks_external_ref_live) on insert and on update,
-- lets one source reuse its own id, ignores deleted tasks and unchanged refs, and never fails a
-- restore; agent_task_create answers `external_ref_taken` (audited) instead of taking a card.
begin;
set local search_path = tests, public, extensions;
select plan(20);

select tests.make_user('xr-admin@test.local', true) as admin_id \gset
select tests.make_agent('xr-dev') as agent_id \gset
select tests.make_agent('xr-qa') as other_id \gset
select tests.make_project('xr-proj') as proj \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{task.write}') as m_dev \gset
select tests.make_mandate(:'other_id', array[:'proj']::uuid[], '{task.write}') as m_qa \gset
select tests.sha256(tests.mint(:'m_dev', :'admin_id')) as k_dev \gset
select tests.sha256(tests.mint(:'m_qa', :'admin_id')) as k_qa \gset

-- A task made in the app and delegated: the bridge wrote its card id.
insert into public.tasks (title, project_id, assignee_type, assignee_id, external_ref)
values ('delegated', :'proj', 'ai', :'agent_id', 'card-1') returning id as delegated \gset

-- 1. the guard ------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('postgres', $$insert into public.tasks (title, source, external_ref) values ('x', 'n8n', 'card-1')$$),
          '23505', 'an insert cannot take a live task''s card');
select ok(tests.error_as('postgres', $$insert into public.tasks (title, source, external_ref) values ('x', 'n8n', 'card-1')$$)
            like '%tasks_external_ref_live%', 'and the error names the constraint the app looks for');
select is(tests.sqlstate_as('postgres', $$insert into public.tasks (title, external_ref) values ('x', 'card-1')$$),
          '23505', 'two tasks made in the app (source null) are two owners');
insert into public.tasks (title, source) values ('mine', 'n8n') returning id as mine \gset
select is(tests.sqlstate_as('postgres', format($$update public.tasks set external_ref = 'card-1' where id = %L$$, :'mine')),
          '23505', 'nor can an update');
select is(tests.sqlstate_as('postgres', format($$update public.tasks set external_ref = 'card-1', status = 'review' where id = %L$$, :'delegated')),
          '00000', 'the holder may be written again with its own card (a repeated callback)');
select is(tests.sqlstate_as('postgres', format($$update public.tasks set external_ref = 'card-2' where id = %L$$, :'delegated')),
          '00000', 'and moved to a new card (delegated again)');
select is(tests.sqlstate_as('postgres', format($$update public.tasks set external_ref = 'card-1' where id = %L$$, :'mine')),
          '00000', 'a card nobody holds any more is free');

-- An integration that reuses its own id.
select is(tests.sqlstate_as('postgres', $$insert into public.tasks (title, source, external_ref) values ('a', 'make', 'make:1234'), ('b', 'make', 'make:1234')$$),
          '00000', 'one source may reuse its own id, in one statement too');
select is(tests.sqlstate_as('postgres', $$insert into public.tasks (title, source, external_ref) values ('c', 'zapier', 'make:1234')$$),
          '23505', 'another source may not');

-- 2. deleted tasks and restores ----------------------------------------------------------------------------------
insert into public.tasks (title, source, external_ref) values ('gone', 'old', 'card-9') returning id as gone \gset
update public.tasks set deleted_at = now() where id = :'gone';
select is(tests.sqlstate_as('postgres', $$insert into public.tasks (title, source, external_ref) values ('new', 'n8n', 'card-9')$$),
          '00000', 'a deleted task does not hold its card');
select is(tests.sqlstate_as('postgres', format($$update public.tasks set deleted_at = null where id = %L$$, :'gone')),
          '00000', 'restoring it never fails');
select is((select external_ref from public.tasks where id = :'gone'), null, 'but the card stays with the live task');
update public.tasks set deleted_at = now() where id = :'delegated';
update public.tasks set deleted_at = null where id = :'delegated';
select is((select external_ref from public.tasks where id = :'delegated'), 'card-2',
          'a restore whose card is still free keeps it');

-- 3. MCP task_create ------------------------------------------------------------------------------------------------
select is(public.agent_task_create(:'k_qa', :'proj', 'steal', p_external_ref => 'card-2') ->> 'reason',
          'external_ref_taken', 'an agent cannot take the card of a task it neither created nor is assigned to');
select is((select count(*)::int from public.audit_log
            where actor_agent_id = :'other_id' and action = 'task.create' and outcome = 'refused'
              and reason = 'external_ref_taken'), 1, 'and the refusal is audited');
select is(public.agent_task_create(:'k_dev', :'proj', 'second', p_external_ref => 'card-2') ->> 'reason',
          'external_ref_taken', 'the assigned agent gets the guard''s refusal as an answer, not an error');
select is(public.agent_task_create(:'k_dev', :'proj', 'own', p_external_ref => 'card-3') ->> 'ok',
          'true', 'a free ref is accepted');
select is(public.agent_task_create(:'k_dev', :'proj', 'own', p_external_ref => 'card-3', p_idempotency_key => 'xr-retry-1') ->> 'ok',
          'true', 'and an agent may reuse its own');

-- 4. privileges ------------------------------------------------------------------------------------------------------
select is((select string_agg(r, ',') from unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, 'public.tasks_external_ref_guard()', 'EXECUTE')),
          null, 'nobody may call the trigger function');
select is((select string_agg(r, ',') from unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, 'public.agent_task_create(text,uuid,text,text,text,text,uuid,text,text,text,text)', 'EXECUTE')),
          'service_role', 'agent_task_create is still service_role only');

select * from finish();
rollback;
