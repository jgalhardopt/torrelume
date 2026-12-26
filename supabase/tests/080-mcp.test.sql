-- The MCP server's RPCs (043–046): a mandate for project A cannot read or write project B
-- through any of them; a missing capability, an expired, paused or revoked mandate and a global key
-- are refused and audited; task_create replays by idempotency key; reports form a version chain that
-- cannot cross projects; an approval request never decides; grants are service_role only.
begin;
set local search_path = tests, public, extensions;
select plan(156);
-- Only this file's audit rows: a database in use already holds refused and allowed rows of its own,
-- and audit_log can never be emptied.
select coalesce(max(id), 0) as audit0 from public.audit_log \gset

select tests.make_user('mcp-admin@test.local', true) as admin_id \gset
select tests.make_agent('test-mcp') as agent_id \gset
select tests.make_agent('test-mcp-helper') as helper_id \gset
select tests.make_project('test-mcp-a') as proj_a \gset
select tests.make_project('test-mcp-b') as proj_b \gset
\set all_caps '{project.read,task.read,task.write,note.write,report.write,phase.write,approval.request}'

-- M1 everything on A · M1b only task.write on A · Mread only project.read · Mtask only task.read ·
-- Mexp expired by time · Mpause paused · Mrevoke revoked. Plus a global key.
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], :'all_caps') as m1 \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{task.write}') as m1b \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as mread \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{task.read}') as mtask \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], :'all_caps') as mexp \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], :'all_caps') as mpause \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], :'all_caps') as mrevoke \gset
select tests.sha256(tests.mint(:'m1', :'admin_id')) as k1 \gset
select tests.sha256(tests.mint(:'m1b', :'admin_id')) as k1b \gset
select tests.sha256(tests.mint(:'mread', :'admin_id')) as kread \gset
select tests.sha256(tests.mint(:'mtask', :'admin_id')) as ktask \gset
select tests.sha256(tests.mint(:'mexp', :'admin_id')) as kexp \gset
select tests.sha256(tests.mint(:'mpause', :'admin_id')) as kpause \gset
select tests.sha256(tests.mint(:'mrevoke', :'admin_id')) as krevoke \gset
select tests.sha256('gsk_test_global_mcp') as kglobal \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('test-global-mcp', :'kglobal', 'gsk_test', '{ingest,agent:read,agent:act}', :'agent_id');

alter table public.mandates disable trigger mandates_before_write;
update public.mandates set created_at = now() - interval '40 days', expires_at = now() - interval '1 day'
 where id = :'mexp';
alter table public.mandates enable trigger mandates_before_write;
select tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'runaway')::text$$, :'mpause')) as _p \gset
select tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_revoke_mandate(%L, 'test revoke')::text$$, :'mrevoke')) as _r \gset

-- Project B's own data, written by the superuser: a task, a report series.
insert into public.tasks (project_id, title, description_md) values (:'proj_b', 'B secret', 'b body')
returning id as tb \gset
insert into public.reports (project_id, title, body_md, author_kind)
values (:'proj_b', 'B report', 'b report body', 'owner') returning id as rb, series_id as sb \gset

-- 0. the wrappers rely on mandate_authorize's check order (042); pin it --------------------------------------
select is(public.mandate_authorize(:'k1', null, null) ->> 'reason', 'capability_missing',
          'mandate_authorize: no capability → capability_missing once the key checks pass');
select is(public.mandate_authorize(:'k1', 'task.read', null) ->> 'reason', 'project_not_in_mandate',
          'mandate_authorize: capability held, no project → project_not_in_mandate');
select is(public.agent_key_check(:'k1') ->> 'ok', 'true', 'agent_key_check: a live mandate key passes');
select is(public.agent_key_check(:'kpause') ->> 'reason', 'mandate_paused', 'agent_key_check: paused refused');
select is(public.agent_grant_check(:'k1', 'project.read') ->> 'ok', 'true', 'agent_grant_check: held capability');
select is(public.agent_grant_check(:'kread', 'task.write') ->> 'reason', 'capability_missing',
          'agent_grant_check: missing capability');

-- 1. grants ---------------------------------------------------------------------------------------------------
create temp table mcp_rpcs (sig regprocedure primary key) on commit drop;
insert into mcp_rpcs values
  ('public.agent_mcp_session(text, text, boolean, text, text, inet)'),
  ('public.agent_project_get(text, uuid, text)'),
  ('public.agent_task_list(text, uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean, boolean, integer, integer, text)'),
  ('public.agent_task_create(text, uuid, text, text, text, text, uuid, text, text, text, text)'),
  ('public.agent_task_update(text, uuid, jsonb, text)'),
  ('public.agent_task_comment(text, uuid, text, text, text)'),
  ('public.agent_attach_report(text, uuid, text, text, uuid, uuid, text, text)'),
  ('public.agent_request_approval(text, uuid, text, text[], text, text, uuid, text, text)');
create temp table mcp_helpers (sig regprocedure primary key) on commit drop;
insert into mcp_helpers values
  ('public.agent_key_check(text)'), ('public.agent_grant_check(text, public.mandate_capability)'),
  ('public.agent_audit(jsonb, text, public.audit_outcome, text, uuid, text, text, jsonb, inet)'),
  ('public.agent_sha256(jsonb)'), ('public.agent_parse_ts(text)'),
  ('public.agent_receipt_replay(uuid, text, text, text)'),
  ('public.agent_task_json(jsonb, boolean, integer)'),
  ('public.agent_tasks_matching(uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean)');

select is((select count(*)::int from mcp_rpcs r join pg_proc p on p.oid = r.sig
            where p.prosecdef and p.proconfig = array['search_path=""']), 8,
          'all 8 MCP RPCs are security definer with search_path = ''''');
select is((select count(*)::int from mcp_helpers r join pg_proc p on p.oid = r.sig
            where not p.prosecdef and p.proconfig = array['search_path=""']), 8,
          'all 8 helpers are security invoker with search_path = ''''');
select is((select count(*)::int from mcp_rpcs r where has_function_privilege('service_role', r.sig, 'EXECUTE')),
          8, 'service_role executes every MCP RPC');
select is((select count(*)::int from mcp_rpcs r
            where has_function_privilege('public', r.sig, 'EXECUTE')
               or has_function_privilege('anon', r.sig, 'EXECUTE')
               or has_function_privilege('authenticated', r.sig, 'EXECUTE')
               or has_function_privilege('torrelume_sentinel', r.sig, 'EXECUTE')
               or has_function_privilege('torrelume_gateway', r.sig, 'EXECUTE')), 0,
          'nobody else executes them (PUBLIC, anon, authenticated, sentinel, gateway)');
select is((select count(*)::int from mcp_helpers r
            where has_function_privilege('public', r.sig, 'EXECUTE')
               or has_function_privilege('anon', r.sig, 'EXECUTE')
               or has_function_privilege('authenticated', r.sig, 'EXECUTE')
               or has_function_privilege('service_role', r.sig, 'EXECUTE')), 0,
          'the helpers are internal: no role executes them');
select is(tests.sqlstate_as('service_role', format(
  $$select public.agent_audit('{}'::jsonb, 'task.create', 'allowed', null, %L, null, null)$$, :'proj_a')),
  '42501', 'service_role cannot write audit rows through the internal helper');
select is(tests.sqlstate_as('authenticated', format(
  $$select public.agent_task_create(%L, %L, 'x')$$, :'k1', :'proj_a'), tests.claims(:'admin_id')),
  '42501', 'the admin session cannot call the agent RPCs');
select ok((select relrowsecurity from pg_class where oid = 'public.agent_receipts'::regclass),
          'agent_receipts has RLS on');
select is((select count(*)::int from unnest(array['anon', 'authenticated', 'service_role']) r(role),
                  unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
            where has_table_privilege(r.role, 'public.agent_receipts', p.priv)), 0,
          'no API role writes agent_receipts directly');
select ok(not has_table_privilege('service_role', 'public.agent_receipts', 'SELECT'),
          'service_role cannot read receipts');

-- 2. agent_mcp_session ------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.initialize', true)::text$$, :'k1'))::jsonb ->> 'agent_slug',
  'test-mcp', 'session: a live mandate key gets its identity');
select is(tests.value_as('service_role', format(
  $$select jsonb_array_length(public.agent_mcp_session(%L) -> 'capabilities')$$, :'k1')), '7',
  'session: all seven capabilities of M1');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L) -> 'projects'$$, :'k1'))::jsonb,
  jsonb_build_array(jsonb_build_object('id', :'proj_a', 'slug', 'test-mcp-a', 'name', 'Test test-mcp-a')),
  'session: the mandate''s projects, and only those');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.tools_call', p_tool => 'task_list') ->> 'reason'$$, :'kglobal')),
  'no_mandate', 'session: a global key is refused (no mandate)');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.tools_list') ->> 'reason'$$, tests.sha256('gsk_nobody'))),
  'unknown_key', 'session: an unknown key is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.initialize') ->> 'reason'$$, :'kpause')),
  'mandate_paused', 'session: a paused mandate is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.initialize') ->> 'reason'$$, :'kexp')),
  'mandate_expired', 'session: an expired mandate is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.initialize') ->> 'reason'$$, :'krevoke')),
  'key_revoked', 'session: a revoked mandate''s key is refused');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log where action like 'mcp.%' and outcome = 'refused'), 4,
          'session: every refusal of a known key wrote a refused audit row');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log where reason = 'unknown_key'), 0,
          'session: an unknown key writes no row (the route aggregates those per IP)');
select is((select format('%s %s %s', reason, actor_mandate_id is null, metadata ->> 'tool') from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mcp.tools_call' and outcome = 'refused'),
          'no_mandate t task_list', 'session: the refused row names the reason and the tool asked for');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log where action like 'mcp.%' and outcome = 'allowed'), 1,
          'session: an allowed check is audited only when asked (initialize), not on every call');
select ok((select last_used_at is not null from public.api_keys where key_hash = :'k1'),
          'session: the key''s last_used_at is bumped');

-- 3. agent_project_get ---------------------------------------------------------------------------------------------
update public.projects set context_md = repeat('c', 20001), goals_md = 'Ship it.' where id = :'proj_a';
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L, %L) -> 'project' ->> 'slug'$$, :'k1', :'proj_a')),
  'test-mcp-a', 'project_get: its own project');
select is(tests.value_as('service_role', format(
  $$select char_length(public.agent_project_get(%L, %L) -> 'project' ->> 'context_md') || ' ' ||
           (public.agent_project_get(%L, %L) -> 'truncated')::text$$, :'k1', :'proj_a', :'k1', :'proj_a')),
  '20000 ["context_md"]', 'project_get: context over 20 000 characters is cut and says so');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L, %L) ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'project_get: project B is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L, %L) ->> 'reason'$$, :'k1', gen_random_uuid())),
  'project_not_in_mandate', 'project_get: a missing project gets the same answer');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L, %L) ->> 'reason'$$, :'ktask', :'proj_a')),
  'capability_missing', 'project_get: refused without project.read');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L, %L) ->> 'reason'$$, :'kglobal', :'proj_a')),
  'no_mandate', 'project_get: a global key is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L) -> 'projects'$$, :'k1'))::jsonb -> 0 ->> 'id', :'proj_a',
  'project_get without a project: the mandate''s projects');
select is(tests.value_as('service_role', format(
  $$select jsonb_array_length(public.agent_project_get(%L) -> 'projects')$$, :'k1')), '1',
  'project_get without a project: B is not listed');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L) ->> 'reason'$$, :'ktask')), 'capability_missing',
  'project_get list mode: refused without project.read');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'project.get' and outcome = 'refused' and project_id = :'proj_b'
              and reason = 'project_not_in_mandate' and actor_mandate_id = :'m1'), 1,
          'project_get: the refusal for B is audited with mandate, project and reason');

-- 4. agent_task_create ----------------------------------------------------------------------------------------------
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'MCP task one', p_description_md => repeat('d', 5000),
           p_priority => 'high', p_idempotency_key => 'idem-create-01')::text$$, :'k1', :'proj_a'))::jsonb
  ->> 'task_id') as t1 \gset
select ok(:'t1' ~ '^[0-9a-f-]{36}$', 'task_create: allowed on its own project');
select is((select format('%s %s %s %s %s %s', project_id = :'proj_a', status, origin, source, is_ai_blocker,
                         assignee_type) from public.tasks where id = :'t1'),
          't todo mcp agent:test-mcp f unassigned', 'task_create: todo, origin mcp, source agent:<slug>, never HITL');
select is((select actor || ' ' || (payload ->> 'via') from public.task_events where task_id = :'t1' and type = 'created'),
          'agent:test-mcp mcp', 'task_create: the created event names the agent');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'MCP task one', p_description_md => repeat('d', 5000),
           p_priority => 'high', p_idempotency_key => 'idem-create-01')::text$$, :'k1', :'proj_a'))::jsonb
  - 'project_id', jsonb_build_object('ok', true, 'task_id', :'t1', 'replayed', true),
  'task_create: the same key and input replays the first task');
select is((select count(*)::int from public.tasks where title = 'MCP task one'), 1,
          'task_create: the replay wrote no second task');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Different title', p_idempotency_key => 'idem-create-01') ->> 'reason'$$,
  :'k1', :'proj_a')), 'idempotency_conflict', 'task_create: the same key with a different input is refused');
select isnt(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'MCP task one', p_description_md => repeat('d', 5000),
           p_priority => 'high', p_idempotency_key => 'idem-create-01') ->> 'task_id'$$, :'k1b', :'proj_a')),
  :'t1', 'task_create: keys are per mandate (another mandate with the same key gets its own task)');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'task.create' and outcome = 'allowed' and (metadata ->> 'replayed')::boolean), 1,
          'task_create: the replay is audited as allowed, replayed');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'task.create' and reason = 'idempotency_conflict'), 1,
          'task_create: the conflict is audited as refused');

select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Into B') ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'task_create: never in project B');
select is((select count(*)::int from public.tasks where project_id = :'proj_b'), 1, 'task_create: B unchanged');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'Child of B', p_parent_task_id => %L) ->> 'reason'$$,
  :'k1', :'proj_a', :'tb')), 'parent_not_in_project', 'task_create: a parent from project B is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x') ->> 'reason'$$, :'kread', :'proj_a')),
  'capability_missing', 'task_create: refused without task.write');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x') ->> 'reason'$$, :'kexp', :'proj_a')),
  'mandate_expired', 'task_create: refused for an expired mandate');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x') ->> 'reason'$$, :'kpause', :'proj_a')),
  'mandate_paused', 'task_create: refused for a paused mandate');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x') ->> 'reason'$$, :'krevoke', :'proj_a')),
  'key_revoked', 'task_create: refused for a revoked mandate');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x') ->> 'reason'$$, :'kglobal', :'proj_a')),
  'no_mandate', 'task_create: refused for a global key');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, repeat('t', 201)) ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_title', 'task_create: title over 200 refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x', p_priority => 'critical') ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_priority', 'task_create: unknown priority refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x', p_deadline_at => 'infinity') ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_deadline', 'task_create: a deadline that is not ISO-8601 refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x', p_assignee => 'nobody-here') ->> 'reason'$$, :'k1', :'proj_a')),
  'unknown_assignee', 'task_create: unknown assignee refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'x', p_idempotency_key => 'short') ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_idempotency_key', 'task_create: idempotency key under 8 characters refused');
select (tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'MCP task two', p_deadline_at => '2026-12-01T09:00:00Z',
           p_assignee => 'test-mcp-helper', p_parent_task_id => %L)::text$$, :'k1', :'proj_a', :'t1'))::jsonb
  ->> 'task_id') as t2 \gset
select is((select format('%s %s %s', deadline_at = '2026-12-01T09:00:00Z', assignee_id = :'helper_id', parent_task_id = :'t1')
             from public.tasks where id = :'t2'), 't t t', 'task_create: deadline, assignee and parent stored');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'task.create' and outcome = 'refused' and project_id = :'proj_b'), 1,
          'task_create: the refusal for B is audited');

-- 5. agent_task_update -----------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "in_progress", "result_md": "half"}') -> 'task' ->> 'status'$$,
  :'k1', :'t1')), 'in_progress', 'task_update: allowed on its own task');
select is((select actor || ' ' || (payload ->> 'to') from public.task_events where task_id = :'t1' and type = 'status'),
          'agent:test-mcp in_progress', 'task_update: the status trigger attributes the move to the agent');
select is((select (payload -> 'fields')::text from public.task_events where task_id = :'t1' and type = 'update'),
          '["result_md", "status"]', 'task_update: an update event lists the fields');
select is(coalesce(current_setting('torrelume.actor', true), ''), '', 'task_update: torrelume.actor does not leak');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k1', :'tb')),
  'task_not_in_mandate', 'task_update: a task in project B is refused');
select is((select status::text from public.tasks where id = :'tb'), 'todo', 'task_update: B''s task unchanged');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k1', gen_random_uuid())),
  'task_not_in_mandate', 'task_update: a task that does not exist gets the same answer');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, jsonb_build_object('project_id', %L)) ->> 'reason'$$,
  :'k1', :'t1', :'proj_b')), 'invalid_patch', 'task_update: no move to another project');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"deleted_at": "2026-11-12T00:00:00Z"}') ->> 'reason'$$, :'k1', :'t1')),
  'invalid_patch', 'task_update: no delete');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"is_ai_blocker": false}') ->> 'reason'$$, :'k1', :'t1')),
  'invalid_patch', 'task_update: the HITL flag is not patchable');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{}') ->> 'reason'$$, :'k1', :'t1')),
  'invalid_patch', 'task_update: an empty patch is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L,
           (select jsonb_object_agg(repeat(chr(97 + i), 3000), 1) from generate_series(0, 11) i)) ->> 'reason'$$,
  :'k1', :'t1')), 'invalid_patch', 'task_update: twelve 3000-character keys are refused, not an error');
select is((select max(octet_length(metadata::text)) < 2000 from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'task.update' and outcome = 'refused' and reason = 'invalid_patch'), true,
          'task_update: and the refused row still fits (key names cut, at most 10)');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "inbox"}') ->> 'reason'$$, :'k1', :'t1')),
  'invalid_status', 'task_update: inbox is not writable');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"title": ""}') ->> 'reason'$$, :'k1', :'t1')),
  'invalid_title', 'task_update: an empty title is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, jsonb_build_object('result_md', repeat('r', 50001))) ->> 'reason'$$,
  :'k1', :'t1')), 'invalid_result', 'task_update: result over 50 000 refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"deadline_at": null}') -> 'task' ->> 'deadline_at'$$, :'k1', :'t2')),
  null, 'task_update: deadline_at null clears it');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'ktask', :'t1')),
  'capability_missing', 'task_update: refused without task.write');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'kpause', :'t1')),
  'mandate_paused', 'task_update: refused for a paused mandate');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'task.update' and outcome = 'refused' and resource = 'task:' || :'tb'
              and reason = 'task_not_in_mandate'), 1, 'task_update: the probe of B''s task is audited');

-- 6. agent_task_comment -----------------------------------------------------------------------------------------------
select (tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, 'Progress: schema done', 'idem-comment-1')::text$$, :'k1', :'t1'))::jsonb
  ->> 'event_id') as e1 \gset
select is((select actor || ' ' || (payload ->> 'note_md') from public.task_events where id = :'e1'::bigint),
          'agent:test-mcp Progress: schema done', 'task_comment: a comment event by the agent');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, 'Progress: schema done', 'idem-comment-1') ->> 'event_id'$$,
  :'k1', :'t1')), :'e1', 'task_comment: the same key replays the first comment');
select is((select count(*)::int from public.task_events where task_id = :'t1' and type = 'comment'), 1,
          'task_comment: one comment after the replay');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, 'peek') ->> 'reason'$$, :'k1', :'tb')),
  'task_not_in_mandate', 'task_comment: not on a task in project B');
select is((select count(*)::int from public.task_events where task_id = :'tb'), 0, 'task_comment: B has no comment');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, 'x') ->> 'reason'$$, :'k1b', :'t1')),
  'capability_missing', 'task_comment: needs note.write (task.write alone is not enough)');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_comment(%L, %L, '   ') ->> 'reason'$$, :'k1', :'t1')),
  'invalid_body', 'task_comment: a blank comment is refused');

-- 7. agent_task_list ----------------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L) ->> 'total'$$, :'k1', :'proj_a')), '3',
  'task_list: the open tasks of project A');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L) ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'task_list: project B is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L, p_task_ids => array[%L, %L]::uuid[]) ->> 'total'$$,
  :'k1', :'proj_a', :'t1', :'tb')), '1', 'task_list: a task id from B in the filter is simply not there');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L) -> 'tasks' -> 0 ->> 'priority'$$, :'k1', :'proj_a')), 'high',
  'task_list: sorted by priority (a high task first)');
select is(tests.value_as('service_role', format(
  $$select (r ->> 'count') || ' ' || (r ->> 'has_more') || ' ' || (r ->> 'next_offset')
      from public.agent_task_list(%L, %L, p_limit => 1) r$$, :'k1', :'proj_a')), '1 true 1',
  'task_list: paged with has_more and next_offset');
select is(tests.value_as('service_role', format(
  $$select (public.agent_task_list(%L, %L, p_limit => 1, p_offset => 2) ->> 'has_more')$$, :'k1', :'proj_a')), 'false',
  'task_list: the last page says no more');
select is(tests.value_as('service_role', format(
  $$select t ->> 'truncated' || ' ' || char_length(t ->> 'description_md')
      from jsonb_array_elements(public.agent_task_list(%L, %L, p_task_ids => array[%L]::uuid[], p_detail => true) -> 'tasks') t$$,
  :'k1', :'proj_a', :'t1')), '["description_md"] 4000', 'task_list: detail bodies are cut at 4000 and say so');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L) -> 'tasks' -> 0 ? 'description_md'$$, :'k1', :'proj_a')), 'false',
  'task_list: no bodies without detail');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L, p_status => array['in_progress']) ->> 'total'$$, :'k1', :'proj_a')), '1',
  'task_list: status filter');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L, p_query => '%%') ->> 'total'$$, :'k1', :'proj_a')), '0',
  'task_list: the text query is a substring, not a LIKE pattern');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L, p_limit => 101) ->> 'reason'$$, :'k1', :'proj_a')), 'invalid_limit',
  'task_list: limit over 100 refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L, p_detail => true, p_limit => 11) ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_limit', 'task_list: detail caps the page at 10');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L, p_status => array['nope']) ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_status', 'task_list: unknown status refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L) ->> 'reason'$$, :'kread', :'proj_a')), 'capability_missing',
  'task_list: refused without task.read');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_list(%L, %L) ->> 'reason'$$, :'kexp', :'proj_a')), 'mandate_expired',
  'task_list: refused for an expired mandate');

-- 8. agent_attach_report ---------------------------------------------------------------------------------------------------
select tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'MCP review', '# v1', p_task_id => %L,
           p_idempotency_key => 'idem-report-1')::text$$, :'k1', :'proj_a', :'t1'))::jsonb as rep1 \gset
select is((:'rep1'::jsonb ->> 'version'), '1', 'report_attach: a new report is version 1');
select (:'rep1'::jsonb ->> 'report_id') as r1, (:'rep1'::jsonb ->> 'series_id') as s1 \gset
select is((select format('%s %s %s %s', author_kind, author_agent_id = :'agent_id', author_mandate_id = :'m1', task_id = :'t1')
             from public.reports where id = :'r1'), 'agent t t t', 'report_attach: authored by the agent under M1');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'MCP review', '# v1', p_task_id => %L,
           p_idempotency_key => 'idem-report-1') ->> 'report_id'$$, :'k1', :'proj_a', :'t1')), :'r1',
  'report_attach: the same key replays the first report');
select (tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'MCP review', '# v2', p_series_id => %L)::text$$,
  :'k1', :'proj_a', :'s1'))::jsonb) as rep2 \gset
select is(format('%s %s', :'rep2'::jsonb ->> 'version', :'rep2'::jsonb ->> 'supersedes' = :'r1'), '2 t',
          'report_attach: the next version is 2 and supersedes v1');
select (:'rep2'::jsonb ->> 'report_id') as r2 \gset
select (tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'MCP review', '# v3', p_series_id => %L)::text$$,
  :'k1', :'proj_a', :'s1'))::jsonb ->> 'report_id') as r3 \gset
select is((select string_agg(format('v%s>%s', version, coalesce(superseded_by::text, 'current')), ' ' order by version)
             from public.reports where series_id = :'s1'),
          format('v1>%s v2>%s v3>current', :'r2', :'r3'), 'report_attach: v1 → v2 → v3, one current version');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'Hijack', '# mine now', p_series_id => %L) ->> 'reason'$$,
  :'k1', :'proj_a', :'sb')), 'series_not_in_project', 'report_attach: a series from project B is refused');
select is((select count(*)::int || ' ' || bool_and(superseded_by is null) from public.reports where series_id = :'sb'),
          '1 true', 'report_attach: B''s series is untouched');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'x', 'y', p_series_id => gen_random_uuid()) ->> 'reason'$$,
  :'k1', :'proj_a')), 'series_not_in_project', 'report_attach: an unknown series gets the same answer');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'x', 'y') ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'report_attach: never in project B');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'x', 'y', p_task_id => %L) ->> 'reason'$$, :'k1', :'proj_a', :'tb')),
  'task_not_in_project', 'report_attach: a task from B cannot be linked');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'x', repeat('b', 200001)) ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_body', 'report_attach: body over 200 000 refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_attach_report(%L, %L, 'x', 'y') ->> 'reason'$$, :'kread', :'proj_a')),
  'capability_missing', 'report_attach: refused without report.write');
select is(tests.value_as('service_role', format(
  $$select (public.agent_project_get(%L, %L) -> 'reports' -> 0 ->> 'id') = %L$$, :'k1', :'proj_a', :'r3')), 'true',
  'project_get: lists the current version of the report');

-- 9. agent_request_approval -------------------------------------------------------------------------------------------------
select tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Publico a migração 046?', array['sim', 'não'],
           p_context_md => 'Testes verdes.', p_task_id => %L, p_idempotency_key => 'idem-approval-1')::text$$,
  :'k1', :'proj_a', :'t1'))::jsonb as ap1 \gset
select (:'ap1'::jsonb ->> 'approval_id') as a1, (:'ap1'::jsonb ->> 'task_id') as ta \gset
select is(:'ap1'::jsonb ->> 'decision', 'pending', 'approval_request: allowed, and pending');
select is((select format('%s %s %s %s', decision, decided_at is null, decided_via is null, options)
             from public.approvals where id = :'a1'), 'pending t t ["sim", "não"]',
          'approval_request: the approval row is pending with the options');
select is((select format('%s %s %s %s %s', project_id = :'proj_a', is_ai_blocker, assignee_type, origin, parent_task_id = :'t1')
             from public.tasks where id = :'ta'), 't t admin mcp t',
          'approval_request: a HITL task for the owner in the same project, under the blocked task');
select is((select count(*)::int from public.task_events
            where task_id = :'t1' and type = 'comment' and payload ->> 'approval_id' = :'a1'), 1,
          'approval_request: the blocked task gets the hand-off comment');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Publico a migração 046?', array['sim', 'não'],
           p_context_md => 'Testes verdes.', p_task_id => %L, p_idempotency_key => 'idem-approval-1') ->> 'approval_id'$$,
  :'k1', :'proj_a', :'t1')), :'a1', 'approval_request: the same key replays the first approval');
select is((select count(*)::int from public.approvals ap join public.tasks t on t.id = ap.task_id
            where t.project_id = :'proj_a'), 1, 'approval_request: one approval after the replay');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"status": "done"}') ->> 'reason'$$, :'k1', :'ta')),
  'task_is_hitl', 'approval_request: the agent cannot close the HITL task');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_update(%L, %L, '{"title": "Approved already"}') ->> 'reason'$$, :'k1', :'ta')),
  'task_is_hitl', 'approval_request: nor rewrite it');
select is((select format('%s %s', t.status, ap.decision) from public.tasks t join public.approvals ap on ap.task_id = t.id
            where ap.id = :'a1'), 'todo pending', 'approval_request: never decided, never closed');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Pode?') ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'approval_request: never in project B');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Pode?', p_task_id => %L) ->> 'reason'$$, :'k1', :'proj_a', :'tb')),
  'task_not_in_mandate', 'approval_request: a blocked task from B is refused (the not-found answer)');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Pode?') ->> 'reason'$$, :'kread', :'proj_a')),
  'capability_missing', 'approval_request: refused without approval.request');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Pode?', array['a', 'b', 'c', 'd', 'e', 'f', 'g']) ->> 'reason'$$,
  :'k1', :'proj_a')), 'invalid_options', 'approval_request: more than 6 options refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Pode?', array['sim', 'sim']) ->> 'reason'$$, :'k1', :'proj_a')),
  'invalid_options', 'approval_request: duplicate options refused');
select is((select priority::text from public.tasks where id = :'ta'), 'high',
          'approval_request: the HITL task is always high, never urgent');
select is(tests.value_as('service_role', format(
  $$select public.agent_request_approval(%L, %L, 'Pode?') ->> 'reason'$$, :'kglobal', :'proj_a')),
  'no_mandate', 'approval_request: a global key is refused');

-- 10. phase_set (042) answers the same way through the same key ----------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'phase_set: project B is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'ok'$$, :'k1', :'proj_a')), 'true',
  'phase_set: its own project');

-- 11. the totals ----------------------------------------------------------------------------------------------------------------
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where outcome = 'refused' and (reason is null or char_length(reason) = 0)), 0,
          'every refused row carries a reason');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where project_id = :'proj_b' and outcome = 'allowed' and actor_kind = 'agent'), 0,
          'no allowed agent action ever touched project B');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where actor_kind = 'agent' and outcome = 'refused' and project_id = :'proj_b'), 8,
          'all eight attempts on project B (one per tool) are on record as refused');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where actor_kind = 'agent' and outcome = 'refused' and actor_mandate_id in (:'mexp', :'mpause', :'mrevoke')),
          8, 'every expired/paused/revoked attempt is on record');
select is((select format('%s %s', count(*), count(distinct mandate_id)) from public.agent_receipts
            where mandate_id in (:'m1', :'m1b', :'mread', :'mtask', :'mexp', :'mpause', :'mrevoke')), '5 2',
          'receipts: one per idempotent write, scoped per mandate');
select is((select count(*)::int from public.approvals where decision <> 'pending'), 0,
          'no approval anywhere was decided by any of these calls');

-- 12. the public-function allowlist (hardening script, 4b) holds for 043–046 and repairs itself ----------
\set tl_sig 'public.agent_task_list(text, uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean, boolean, integer, integer, text)'
\set audit_sig 'public.agent_audit(jsonb, text, public.audit_outcome, text, uuid, text, text, jsonb, inet)'
select is(torrelume_guard.check_hardening(), 'ok', 'harden self-check: ok with 043–046 applied');
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 0,
          'no function in public is executable by PUBLIC, anon or authenticated outside the allowlist');
grant execute on function :tl_sig to anon;
select matches(tests.error_as('supabase_admin', 'select torrelume_guard.check_hardening()'),
               '^42501 hardening: .*agent_task_list.* to anon is executable outside the allowlist',
               'the self-check fails when anon may run agent_task_list');
select is(torrelume_guard.repair_public_execute(), 1, 'the repair revokes exactly that grant');
select is(torrelume_guard.check_hardening(), 'ok', 'and the self-check passes again');
select ok(not has_function_privilege('anon', :'tl_sig'::regprocedure, 'EXECUTE'), 'anon no longer runs it');
select ok(has_function_privilege('service_role', :'tl_sig'::regprocedure, 'EXECUTE'),
          'service_role keeps it (the repair touches only PUBLIC, anon, authenticated)');
grant execute on function :audit_sig to authenticated;
grant execute on function public.is_admin() to public;
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 3,
          'authenticated on an internal helper and PUBLIC on is_admin (PUBLIC + anon) are violations');
select is(torrelume_guard.repair_public_execute(), 2, 'the repair revokes PUBLIC first, then the direct grant');
select ok(has_function_privilege('authenticated', 'public.is_admin()', 'EXECUTE'),
          'authenticated keeps is_admin (allowlisted: every RLS policy calls it)');
select ok(not has_function_privilege('anon', 'public.is_admin()', 'EXECUTE'), 'anon does not');
select ok(not has_function_privilege('authenticated', :'audit_sig'::regprocedure, 'EXECUTE'),
          'authenticated lost the internal helper');
select ok(has_function_privilege('anon', 'public.similarity(text, text)', 'EXECUTE'),
          'pg_trgm stays as the extension made it (allowlisted)');
select is(torrelume_guard.repair_public_execute(), 0, 'a second repair finds nothing');

select * from finish();
rollback;
