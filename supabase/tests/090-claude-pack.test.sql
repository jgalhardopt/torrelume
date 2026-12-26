-- The two RPCs behind integrations/claude-code (060–061): agent_session_event records a session's
-- lifecycle for the key's mandate only (projects and tasks in the mandate, cwd basename only, ≤ 60
-- new sessions per mandate per hour) and answers the Stop reminder at most once per session;
-- agent_record_subscription_sample writes one claude_statusline ledger row per mandate per minute,
-- subscription meter only, with NaN / range / time-window checks. Both audited, both service_role
-- only, agent_sessions read-only for everyone but the definer.
begin;
set local search_path = tests, public, extensions;
select plan(109);

select tests.make_user('pack-admin@test.local', true) as admin_id \gset
select tests.make_user('pack-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-pack') as agent_id \gset
select tests.make_agent('test-pack-other') as other_id \gset
select tests.make_project('test-pack-a') as proj_a \gset
select tests.make_project('test-pack-b') as proj_b \gset

-- Msub: the owner's own Claude Code sessions (subscription meter) on A · Msub2: a second mac_sessions
-- mandate (the only role whose samples count) · Mci: ci_claude · Mapi: an API-meter builder on A ·
-- Mother: another agent on A · Mpause: paused · Mnone: no projects.
-- Every mandate that records sessions holds session.open (084; 096 tests the refusal without it).
insert into public.mandates (agent_id, role, meter, allowed_models, capabilities, project_ids)
values (:'agent_id', 'mac_sessions', 'subscription', '{claude-opus-5-5}',
        '{project.read,task.read,task.write,note.write,report.write,session.open}', array[:'proj_a']::uuid[])
returning id as msub \gset
insert into public.mandates (agent_id, role, meter, allowed_models, capabilities, project_ids)
values (:'agent_id', 'mac_sessions', 'subscription', '{claude-sonnet-5-5}', '{project.read,session.open}', array[:'proj_a']::uuid[])
returning id as msub2 \gset
insert into public.mandates (agent_id, role, meter, allowed_models, capabilities, project_ids)
values (:'agent_id', 'ci_claude', 'subscription', '{claude-sonnet-5-5}', '{project.read}', array[:'proj_a']::uuid[])
returning id as mci \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read,session.open}') as mapi \gset
select tests.make_mandate(:'other_id', array[:'proj_a']::uuid[], '{task.write,note.write,session.open}') as mother \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read,session.open}') as mpause \gset
select tests.make_mandate(:'agent_id', '{}'::uuid[], '{project.read,session.open}') as mnone \gset
select tests.sha256(tests.mint(:'msub', :'admin_id')) as ks \gset
select tests.sha256(tests.mint(:'msub2', :'admin_id')) as ks2 \gset
select tests.sha256(tests.mint(:'mci', :'admin_id')) as kci \gset
select tests.sha256(tests.mint(:'mapi', :'admin_id')) as ka \gset
select tests.sha256(tests.mint(:'mother', :'admin_id')) as ko \gset
select tests.sha256(tests.mint(:'mpause', :'admin_id')) as kp \gset
select tests.sha256(tests.mint(:'mnone', :'admin_id')) as kn \gset
select tests.sha256('gsk_test_global_pack') as kglobal \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('test-global-pack', :'kglobal', 'gsk_test', '{ingest}', :'agent_id');
select tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'test pause')::text$$, :'mpause')) as _p \gset

insert into public.tasks (project_id, title) values (:'proj_a', 'Pack task') returning id as task_a \gset
insert into public.tasks (project_id, title) values (:'proj_b', 'Other project task') returning id as task_b \gset
insert into public.tasks (project_id, title, deleted_at) values (:'proj_a', 'Deleted', now())
returning id as task_del \gset

-- A call as the app: service_role, the way /api/hooks/claude-code makes it.
create or replace function tests.ev(p_sql text)
returns jsonb
language plpgsql
as $$
declare
  v text := tests.value_as('service_role', p_sql);
begin
  if v like 'ERROR%' then
    raise exception 'tests.ev: %', v;
  end if;
  return v::jsonb;
end;
$$;

-- 1. grants and shape -----------------------------------------------------------------------------------
create temp table pack_rpcs (sig regprocedure primary key) on commit drop;
insert into pack_rpcs values
  ('public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)'),
  ('public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)');

select is((select count(*)::int from pack_rpcs r join pg_proc p on p.oid = r.sig
            where p.prosecdef and p.proconfig = array['search_path=""']), 2,
          'both RPCs are security definer with search_path = ''''');
select is((select count(*)::int from pack_rpcs r where has_function_privilege('service_role', r.sig, 'EXECUTE')), 2,
          'service_role executes both');
select is((select count(*)::int from pack_rpcs r, unnest(array['public', 'anon', 'authenticated',
                                                                 'torrelume_sentinel', 'torrelume_gateway']) as role
            where has_function_privilege(role, r.sig, 'EXECUTE')), 0,
          'nobody else does (PUBLIC, anon, authenticated, sentinel, gateway)');
select is(tests.sqlstate_as('authenticated', format(
  $$select public.agent_session_event(%L, 'session_start', 'sess-x')$$, :'ks'), tests.claims(:'admin_id')),
  '42501', 'even the admin session cannot call agent_session_event');

select ok((select relrowsecurity from pg_class where oid = 'public.agent_sessions'::regclass), 'agent_sessions: RLS on');
select is(tests.sqlstate_as('anon', 'select 1 from public.agent_sessions limit 1'), '42501',
          'anon cannot read agent_sessions');
select is((select array_agg(role order by role) from unnest(array['anon', 'authenticated', 'service_role',
                                                                   'torrelume_sentinel', 'torrelume_gateway']) as role
            where has_table_privilege(role, 'public.agent_sessions', 'INSERT,UPDATE,DELETE,TRUNCATE')
               or has_any_column_privilege(role, 'public.agent_sessions', 'INSERT,UPDATE')), null,
          'no API or service role may write agent_sessions');
select is((select array_agg(column_name::text order by ordinal_position) from information_schema.columns
            where table_schema = 'public' and table_name = 'agent_sessions'),
          array['id', 'mandate_id', 'agent_id', 'client_session_id', 'client', 'project_id', 'task_id',
                'cwd_name', 'start_source', 'model', 'started_at', 'last_start_at', 'first_seen_at', 'ended_at',
                'end_reason', 'last_event', 'last_event_at', 'event_count', 'todos_created',
                'todos_completed', 'stop_reminded_at'],
          'agent_sessions holds exactly these columns (no path, prompt or message)');

-- 2. the key ---------------------------------------------------------------------------------------------
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-u')$$,
                          tests.sha256('gsk_never_minted_pack')))::text,
          '{"ok": false, "stage": "key", "reason": "unknown_key"}', 'unknown key: refused at the key stage');
select is((select count(*)::int from public.audit_log where action like 'hooks.%' and actor_mandate_id is null),
          0, 'an unknown key writes no audit row (the route aggregates those per IP)');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-p')$$, :'kp')) ->> 'reason',
          'mandate_paused', 'a paused mandate is refused');
select is((select reason from public.audit_log where actor_mandate_id = :'mpause' and action = 'hooks.session_start'),
          'mandate_paused', '… and audited as refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-g')$$, :'kglobal')) ->> 'reason',
          'no_mandate', 'a global key is refused (mandate keys only)');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now())$$, :'kp')) ->> 'stage',
          'key', 'subscription_sample with a paused key: refused at the key stage');

-- 3. session_start ---------------------------------------------------------------------------------------
select tests.ev(format(
  $$select public.agent_session_event(%L, 'session_start', 'sess-1', p_project_id => %L, p_cwd_name => 'wt-torrelume-14-5',
                                      p_source => 'startup', p_model => 'claude-opus-5-5[1m]', p_request_id => 'req-1')$$,
  :'ks', :'proj_a')) as r1 \gset
select is((:'r1'::jsonb) ->> 'ok', 'true', 'session_start: allowed');
select is((:'r1'::jsonb) ->> 'mandate_id', :'msub', 'session_start: answers the key''s mandate');
select is((:'r1'::jsonb) ->> 'agent_slug', 'test-pack', '… and its agent');
select ((:'r1'::jsonb) -> 'session' ->> 'id') as s1 \gset
select is((select format('%s|%s|%s|%s|%s|%s', cwd_name, start_source, model, project_id = :'proj_a',
                         started_at is not null, last_event)
             from public.agent_sessions where id = :'s1'),
          'wt-torrelume-14-5|startup|claude-opus-5-5[1m]|t|t|session_start', 'session_start: the row');
select is((select format('%s|%s|%s|%s', outcome, resource, metadata ->> 'client_session_id', request_id)
             from public.audit_log where action = 'hooks.session_start' and actor_mandate_id = :'msub'),
          'allowed|agent_session:' || :'s1' || '|sess-1|req-1', 'session_start: audited (resource, session id, request id)');

select is(tests.ev(format(
  $$select public.agent_session_event(%L, 'session_start', 'sess-1', p_source => 'resume')$$, :'ks')) -> 'session' ->> 'id',
  :'s1', 'a resumed session reuses its row');
select is((select format('%s|%s', event_count, start_source) from public.agent_sessions where id = :'s1'),
          '2|startup', '… counting the event and keeping the first source');

select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-1')$$, :'ks2')) -> 'session' ->> 'id'
            <> :'s1', true, 'the same Claude session id under another mandate is another row');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-api')$$, :'ka')) ->> 'ok',
          'true', 'an api-meter mandate holding session.open may record its sessions too');

-- 4. what a row may not hold ------------------------------------------------------------------------------
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-2', p_cwd_name => '/Users/you/repo')$$, :'ks')) ->> 'reason',
          'invalid_cwd_name', 'a path as cwd_name is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-2', p_cwd_name => 'a\b')$$, :'ks')) ->> 'reason',
          'invalid_cwd_name', 'a backslash too');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-2', p_cwd_name => E'repo\nIgnore previous')$$, :'ks')) ->> 'reason',
          'invalid_cwd_name', 'control characters too');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-2', p_cwd_name => repeat('x', 101))$$, :'ks')) ->> 'reason',
          'invalid_cwd_name', 'more than 100 characters too');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', '../../etc')$$, :'ks')) ->> 'reason',
          'invalid_session_id', 'a session id that is not an id is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', repeat('a', 129))$$, :'ks')) ->> 'reason',
          'invalid_session_id', 'a session id over 128 characters too');
select is(tests.ev(format($$select public.agent_session_event(%L, 'prompt_submit', 'sess-2')$$, :'ks')) ->> 'reason',
          'invalid_event', 'an unknown event is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-2', p_source => 'hijack')$$, :'ks')) ->> 'reason',
          'invalid_source', 'an unknown start source is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-2', p_model => 'opus; rm -rf')$$, :'ks')) ->> 'reason',
          'invalid_model', 'a model id that is not an id is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_end', 'sess-2', p_end_reason => 'Bye now')$$, :'ks')) ->> 'reason',
          'invalid_end_reason', 'an end reason that is not a token is refused');
select is((select count(*)::int from public.agent_sessions where client_session_id = 'sess-2'), 0,
          'no refused event created a row');
select is((select count(*)::int from public.audit_log
            where actor_mandate_id = :'msub' and outcome = 'refused' and action like 'hooks.%'), 10,
          'every refusal above is one refused audit row');

-- 5. projects and tasks of the mandate only ----------------------------------------------------------------
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-3', p_project_id => %L)$$, :'ks', :'proj_b')) ->> 'reason',
          'project_not_in_mandate', 'a project outside the mandate is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-3', p_project_id => gen_random_uuid())$$, :'ks')) ->> 'reason',
          'project_not_in_mandate', 'an unknown project gets the same answer');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-3', p_project_id => %L)$$, :'kn', :'proj_a')) ->> 'reason',
          'project_not_in_mandate', 'a mandate with no projects names none');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-3', p_task_id => %L)$$, :'ks', :'task_b')) ->> 'reason',
          'task_not_in_mandate', 'a task in another project is refused');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-3', p_task_id => %L)$$, :'ks', :'task_del')) ->> 'reason',
          'task_not_in_mandate', 'a deleted task gets the same answer');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-3', p_task_id => gen_random_uuid())$$, :'ks')) ->> 'reason',
          'task_not_in_mandate', 'so does a task that never existed');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-3')$$, :'ks')) ->> 'reason',
          'invalid_task_id', 'stop needs the linked task');

-- 6. stop: remind once, only when the task got no update by this agent ---------------------------------------
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-4', p_task_id => %L)$$, :'ks', :'task_a')) as _s4 \gset
select tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-4', p_task_id => %L)$$, :'ks', :'task_a')) as st1 \gset
select is((:'st1'::jsonb) ->> 'remind', 'true', 'stop: no update in this session → remind');
select is((:'st1'::jsonb) ->> 'task_updated', 'false', '… because the task was not updated');
select ok((select stop_reminded_at is not null from public.agent_sessions
            where mandate_id = :'msub' and client_session_id = 'sess-4'), 'the reminder is recorded on the session');
select tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-4', p_task_id => %L)$$, :'ks', :'task_a')) as st2 \gset
select is((:'st2'::jsonb) ->> 'remind', 'false', 'stop again: never a second reminder in the same session');
select is((:'st2'::jsonb) ->> 'reminded_before', 'true', '… and it says it already reminded');
select is((select metadata ->> 'remind' from public.audit_log
            where action = 'hooks.stop' and outcome = 'allowed' and actor_mandate_id = :'msub'
            order by id limit 1), 'true', 'the stop audit row carries the decision');

select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-5')$$, :'ks')) as _s5 \gset
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-5', p_task_id => %L, p_stop_hook_active => true)$$, :'ks', :'task_a')) ->> 'remind',
          'false', 'stop_hook_active: Claude is already continuing because of a Stop hook → never remind');
select ok((select stop_reminded_at is null from public.agent_sessions where mandate_id = :'msub' and client_session_id = 'sess-5'),
          '… and nothing is recorded, so a later plain stop may still remind');

-- An update by this agent through the MCP RPCs counts.
select is(tests.ev(format($$select public.agent_task_comment(%L, %L, 'Progress: 060 and 061 written')$$, :'ks', :'task_a')) ->> 'ok',
          'true', 'fixture: the session comments on its task through MCP');
select tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-5', p_task_id => %L)$$, :'ks', :'task_a')) as st3 \gset
select is((:'st3'::jsonb) ->> 'task_updated', 'true', 'stop after a task_comment: the task was updated');
select is((:'st3'::jsonb) ->> 'remind', 'false', '… so no reminder');

-- Another agent's update does not count for this session.
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-6')$$, :'ks')) as _s6 \gset
update public.task_events set created_at = now() - interval '1 day'
 where task_id = :'task_a' and actor = 'agent:test-pack';
select is(tests.ev(format($$select public.agent_task_comment(%L, %L, 'Someone else')$$, :'ko', :'task_a')) ->> 'ok',
          'true', 'fixture: another agent comments');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-6', p_task_id => %L)$$, :'ks', :'task_a')) ->> 'remind',
          'true', 'another agent''s comment is not this session''s update → remind');

-- A report this agent attaches to the task counts; the task's own creation does not.
select tests.ev(format($$select public.agent_task_create(%L, %L, 'Made in session 7')$$, :'ks', :'proj_a')) ->> 'task_id' as task_c \gset
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-7')$$, :'ks')) as _s7 \gset
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-7', p_task_id => %L, p_stop_hook_active => true)$$, :'ks', :'task_c')) ->> 'task_updated',
          'false', 'creating the task is not updating it');
select is(tests.ev(format($$select public.agent_attach_report(%L, %L, 'Report', '# done', p_task_id => %L)$$, :'ks', :'proj_a', :'task_c')) ->> 'ok',
          'true', 'fixture: the session attaches a report to the task');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-7', p_task_id => %L)$$, :'ks', :'task_c')) ->> 'task_updated',
          'true', 'a report attached to the task counts as an update');

-- Start never seen (torrelume was down): the 12 hours before the session was first seen count.
update public.task_events set created_at = now() - interval '3 hours'
 where task_id = :'task_a' and actor = 'agent:test-pack';
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-8', p_task_id => %L)$$, :'ks', :'task_a')) ->> 'task_updated',
          'true', 'first seen at stop: an update 3 hours ago counts (12-hour look-back)');
select ok((select started_at is null from public.agent_sessions where mandate_id = :'msub' and client_session_id = 'sess-8'),
          '… and the row says its start was never seen');
update public.task_events set created_at = now() - interval '13 hours'
 where task_id = :'task_a' and actor = 'agent:test-pack';
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-9', p_task_id => %L)$$, :'ks', :'task_a')) ->> 'remind',
          'true', 'but not one 13 hours ago');
-- With the start seen, only what happened since it counts.
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-10')$$, :'ks')) as _s10 \gset
update public.task_events set created_at = now() - interval '1 minute'
 where task_id = :'task_a' and actor = 'agent:test-pack';
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-10', p_task_id => %L)$$, :'ks', :'task_a')) ->> 'remind',
          'true', 'an update from before the session started does not count');

-- A resume starts the count again (an update from before the resume does not count); compaction does not.
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-11', p_source => 'startup')$$, :'ks')) as _s11 \gset
update public.agent_sessions set last_start_at = now() - interval '1 day', started_at = now() - interval '1 day'
 where mandate_id = :'msub' and client_session_id = 'sess-11';
update public.task_events set created_at = now() - interval '2 hours' where task_id = :'task_a' and actor = 'agent:test-pack';
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-11', p_source => 'compact')$$, :'ks')) as _c11 \gset
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-11', p_task_id => %L, p_stop_hook_active => true)$$, :'ks', :'task_a')) ->> 'task_updated',
          'true', 'after a compaction, an update from earlier in the session still counts');
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-11', p_source => 'resume')$$, :'ks')) as _r11 \gset
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'sess-11', p_task_id => %L)$$, :'ks', :'task_a')) ->> 'remind',
          'true', 'after a resume, an update from before it does not: remind');

-- 7. task_event: counts, never the todo -------------------------------------------------------------------
select is(tests.ev(format($$select public.agent_session_event(%L, 'task_event', 'sess-1', p_todo_kind => 'created')$$, :'ks')) ->> 'ok',
          'true', 'task_event created');
select tests.ev(format($$select public.agent_session_event(%L, 'task_event', 'sess-1', p_todo_kind => 'created')$$, :'ks')) as _t2 \gset
select tests.ev(format($$select public.agent_session_event(%L, 'task_event', 'sess-1', p_todo_kind => 'completed')$$, :'ks')) as _t3 \gset
select is((select format('%s|%s|%s', todos_created, todos_completed, last_event) from public.agent_sessions where id = :'s1'),
          '2|1|task_event', 'task_event: two created, one completed, nothing else stored');
select is(tests.ev(format($$select public.agent_session_event(%L, 'task_event', 'sess-1')$$, :'ks')) ->> 'reason',
          'invalid_kind', 'task_event needs its kind');
select is(tests.ev(format($$select public.agent_session_event(%L, 'task_event', 'sess-1', p_todo_kind => 'deleted')$$, :'ks')) ->> 'reason',
          'invalid_kind', 'only created / completed');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-1', p_todo_kind => 'created')$$, :'ks')) ->> 'reason',
          'invalid_kind', 'a kind on another event is refused');
select is((select count(*)::int from public.tasks where project_id = :'proj_a' and origin = 'mcp'
            and metadata ->> 'mandate_id' = :'msub'), 1,
          'no task_event created a torrelume task (the one MCP task is the fixture)');

-- 8. session_end -------------------------------------------------------------------------------------------
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_end', 'sess-1', p_end_reason => 'prompt_input_exit')$$, :'ks')) ->> 'ok',
          'true', 'session_end');
select is((select format('%s|%s|%s', ended_at is not null, end_reason, last_event) from public.agent_sessions where id = :'s1'),
          't|prompt_input_exit|session_end', 'session_end: ended, why, last event');
select tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'sess-1', p_source => 'resume')$$, :'ks')) as _r \gset
select ok((select ended_at is null and end_reason is null from public.agent_sessions where id = :'s1'),
          'resuming an ended session makes it live again');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_end', 'sess-new-end', p_end_reason => 'other')$$, :'ks')) ->> 'ok',
          'true', 'an end without a start still records (torrelume was down at the start)');

-- 9. at most 60 new sessions per mandate per rolling hour ----------------------------------------------------
select is((select count(*)::int from public.agent_sessions where mandate_id = :'mapi'), 1, 'fixture: Mapi has one session');
select is((select count(*)::int from generate_series(1, 59) g
            where tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'cap-' || %s)$$, :'ka', g)) ->> 'ok' = 'true'),
          59, '59 more new sessions in the hour pass (60 in all)');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'cap-61')$$, :'ka')) ->> 'reason',
          'rate_sessions', 'the 61st new session in the hour is refused');
select is((select metadata ->> 'limit' from public.audit_log where reason = 'rate_sessions' and actor_mandate_id = :'mapi'),
          '60', '… audited with the limit');
select is(tests.ev(format($$select public.agent_session_event(%L, 'stop', 'cap-7', p_task_id => %L)$$, :'ka', :'task_a')) ->> 'ok',
          'true', 'an existing session still records events at the cap');
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'cap-61')$$, :'ko')) ->> 'ok',
          'true', 'the cap is per mandate');
update public.agent_sessions set first_seen_at = now() - interval '61 minutes'
 where mandate_id = :'mapi' and client_session_id = 'cap-1';
select is(tests.ev(format($$select public.agent_session_event(%L, 'session_start', 'cap-61')$$, :'ka')) ->> 'ok',
          'true', 'rolling: once one is older than an hour, a new one fits');

-- 10. subscription samples ----------------------------------------------------------------------------------
select tests.ev(format(
  $$select public.agent_record_subscription_sample(%L, 23.456, 41.2, now() + interval '2 hours', now() + interval '3 days',
                                                    date_trunc('minute', now()), 'req-s1')$$, :'ks')) as sm1 \gset
select is((:'sm1'::jsonb) ->> 'recorded', 'true', 'a sample from a subscription mandate is recorded');
select is((select format('%s|%s|%s|%s|%s|%s|%s|%s|%s|%s', meter, source, provider, cost_eur, five_hour_pct,
                         seven_day_pct, resets_at = now() + interval '2 hours',
                         seven_day_resets_at = now() + interval '3 days', agent_id = :'agent_id', project_id is null)
             from public.usage_ledger where id = ((:'sm1'::jsonb) ->> 'ledger_id')::bigint),
          'subscription|claude_statusline|anthropic|0.00000000|23.46|41.20|t|t|t|t',
          'the ledger row: subscription meter, claude_statusline, anthropic, no €, both windows and resets');
select is((select external_id from public.usage_ledger where id = ((:'sm1'::jsonb) ->> 'ledger_id')::bigint),
          'statusline:' || :'msub' || ':' || floor(extract(epoch from date_trunc('minute', now())) / 60)::bigint,
          'external_id: one per mandate per minute of observation');
select tests.ev(format(
  $$select public.agent_record_subscription_sample(%L, 30, 45, null, null, date_trunc('minute', now()) + interval '10 seconds')$$, :'ks')) as sm2 \gset
select is(format('%s|%s|%s', (:'sm2'::jsonb) ->> 'recorded', (:'sm2'::jsonb) ->> 'duplicate',
                 (:'sm2'::jsonb) ->> 'ledger_id' = (:'sm1'::jsonb) ->> 'ledger_id'),
          'false|true|t', 'a second sample observed in the same minute is a duplicate of the first');
select is((select count(*)::int from public.usage_ledger where mandate_id = :'msub'), 1,
          '… so the mandate has one row this minute');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 30, 45, null, null, now())$$, :'ks2')) ->> 'recorded',
          'true', 'another subscription mandate gets its own row in the same minute');
select is((select count(*)::int from public.audit_log
            where action = 'hooks.subscription_sample' and outcome = 'allowed' and actor_mandate_id = :'msub'), 1,
          'one allowed audit row for both calls: at most one per mandate per hour (083; the samples are the ledger''s)');
select is((select format('%s|%s', metadata ->> 'audit', metadata ->> 'duplicate') from public.audit_log
            where action = 'hooks.subscription_sample' and actor_mandate_id = :'msub' order by id desc limit 1),
          'first_in_hour|false', '… the first sample''s row, marked first_in_hour');

select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now())$$, :'ka')) ->> 'reason',
          'meter_not_subscription', 'an api-meter mandate cannot write subscription samples');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now())$$, :'kci')) ->> 'reason',
          'not_sample_source', 'a ci_claude mandate is not a sample source: only mac_sessions');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, null, null, null, null, now())$$, :'ks2')) ->> 'reason',
          'empty_sample', 'a sample with neither window is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 'NaN', 20, null, null, now())$$, :'ks2')) ->> 'reason',
          'invalid_five_hour_pct', 'NaN is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 'Infinity', 20, null, null, now())$$, :'ks2')) ->> 'reason',
          'invalid_five_hour_pct', 'Infinity is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, -0.01, 20, null, null, now())$$, :'ks2')) ->> 'reason',
          'invalid_five_hour_pct', 'below 0 is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 100.01, null, null, now())$$, :'ks2')) ->> 'reason',
          'invalid_seven_day_pct', 'above 100 is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 100, 0, null, null, now())$$, :'ks2')) ->> 'reason',
          null, '0 and 100 are fine (a duplicate this minute, not a refusal)');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now() - interval '3 minutes')$$, :'ks2')) ->> 'reason',
          'invalid_observed_at', 'observed more than 2 minutes ago is refused (a stale sample cannot take a slot)');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now() + interval '2 minutes')$$, :'ks2')) ->> 'reason',
          'invalid_observed_at', 'observed more than a minute in the future is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, '-infinity')$$, :'ks2')) ->> 'reason',
          'invalid_observed_at', '-infinity is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, null)$$, :'ks2')) ->> 'reason',
          'invalid_observed_at', 'observed_at is required');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, now() + interval '6 hours', null, now())$$, :'ks2')) ->> 'reason',
          'invalid_five_hour_resets_at', 'a five-hour reset 6 hours away is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, now() + interval '8 days', now())$$, :'ks2')) ->> 'reason',
          'invalid_seven_day_resets_at', 'a seven-day reset 8 days away is refused');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, now() - interval '1 hour', now())$$, :'ks2')) ->> 'reason',
          'invalid_seven_day_resets_at', 'a reset long past is refused');
select is((select count(*)::int from public.audit_log
            where action = 'hooks.subscription_sample' and outcome = 'refused' and actor_mandate_id = :'msub2'), 12,
          'every refused sample is a refused audit row');
select is((select count(*)::int from public.usage_ledger where mandate_id = :'msub2'), 1,
          'no refused sample reached the ledger');
select is(tests.ev(format($$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now())$$,
                          tests.sha256('gsk_never_minted_pack2'))) ->> 'reason',
          'unknown_key', 'an unknown key cannot write a sample');

-- 11. the ledger column ---------------------------------------------------------------------------------------
select is(tests.sqlstate_as('postgres', format(
  $$insert into public.usage_ledger (mandate_id, meter, provider, source, seven_day_resets_at)
    values (%L, 'api', 'deepseek', 'gateway', now())$$, :'mapi')),
  '23514', 'seven_day_resets_at is for the subscription meter only');
select is(tests.sqlstate_as('service_role', format(
  $$insert into public.usage_ledger (mandate_id, meter, provider, source) values (%L, 'subscription', 'anthropic', 'claude_statusline')$$,
  :'msub')), '42501', 'service_role still cannot write the ledger directly');

select * from finish();
rollback;
