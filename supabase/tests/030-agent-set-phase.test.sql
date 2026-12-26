-- agent_set_phase: refused without phase.write, for another project, for an expired or a paused
-- mandate (and for revoked/unknown/global keys); allowed otherwise, with history and audit.
-- Plus: every other writer of projects.phase also leaves a history row.
begin;
set local search_path = tests, public, extensions;
select plan(50);

select tests.make_user('phase-admin@test.local', true) as admin_id \gset
select tests.make_agent('test-phase') as agent_id \gset
select tests.make_project('test-phase-a') as proj_a \gset
select tests.make_project('test-phase-b') as proj_b \gset

-- Mandates: M1 phase.write on A; M2 on A without phase.write; M3 expires by time; M4 is paused;
-- M5 is fine but its key gets revoked.
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read,phase.write}') as m1 \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read,task.write}') as m2 \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{phase.write}') as m3 \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{phase.write}') as m4 \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{phase.write}') as m5 \gset
select tests.sha256(tests.mint(:'m1', :'admin_id')) as k1 \gset
select tests.sha256(tests.mint(:'m2', :'admin_id')) as k2 \gset
select tests.sha256(tests.mint(:'m3', :'admin_id')) as k3 \gset
select tests.sha256(tests.mint(:'m4', :'admin_id')) as k4 \gset
select tests.sha256(tests.mint(:'m5', :'admin_id')) as k5 \gset

-- A global key (no mandate): the kind every existing integration holds.
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('test-global', tests.sha256('gsk_test_global_key_for_phase_tests'), 'gsk_test',
        '{agent:read,agent:act}', :'agent_id');

-- M3 past its expiry (status still active: time alone must be enough). The before-trigger refuses
-- to *write* an expired active mandate, so the clock is moved with it off for this fixture only.
alter table public.mandates disable trigger mandates_before_write;
update public.mandates set created_at = now() - interval '40 days', expires_at = now() - interval '1 day'
 where id = :'m3';
alter table public.mandates enable trigger mandates_before_write;

select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'runaway: task worked 6 times in an hour') ->> 'status'$$,
  :'m4')), 'paused', 'fixture: M4 paused by the sentinel');
update public.api_keys set revoked_at = now() where mandate_id = :'m5';

-- 1. refusals ---------------------------------------------------------------------------------------------
-- Each: {ok:false, reason}; nothing changes.
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k2', :'proj_a')),
  'capability_missing', 'refused without phase.write');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k1', :'proj_b')),
  'project_not_in_mandate', 'refused for a project outside the mandate');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k1', gen_random_uuid())),
  'project_not_in_mandate', 'a project that does not exist gets the same answer (no probing)');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k3', :'proj_a')),
  'mandate_expired', 'refused for an expired mandate (time passed, status still active)');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k4', :'proj_a')),
  'mandate_paused', 'refused for a paused mandate');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k5', :'proj_a')),
  'key_revoked', 'refused for a revoked key');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, tests.sha256('gsk_nobody'), :'proj_a')),
  'unknown_key', 'refused for an unknown key');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, 'not-a-hash', :'proj_a')),
  'unknown_key', 'refused for something that is not a key hash');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$,
  tests.sha256('gsk_test_global_key_for_phase_tests'), :'proj_a')),
  'no_mandate', 'refused for a global key (no mandate)');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build', p_evidence_url => 'http://example.com/pr/1') ->> 'reason'$$,
  :'k1', :'proj_a')), 'invalid_evidence_url', 'refused for a non-https evidence link');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build', p_note => repeat('x', 501)) ->> 'reason'$$,
  :'k1', :'proj_a')), 'invalid_note', 'refused for a note over 500 characters');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build', p_evidence_url => %L) ->> 'reason'$$,
  :'k1', :'proj_a', e.url)), 'invalid_evidence_url', 'refused evidence: ' || e.label)
  from (values ('newline and markup', E'https://x.y/\n<script>alert(1)</script>'),
               ('https: without //', 'https:javascript:alert(1)'),
               ('a quote', 'https://x.y/"onmouseover'),
               ('11 characters', 'https://a.b')) as e(label, url)
 order by e.label;

-- The expiry job turns M3 expired; the answer stays the same.
select cmp_ok(tests.value_as('service_role', 'select public.expire_mandates()')::int, '>=', 1,
              'expire_mandates marks the expired mandate');
select is((select status::text from public.mandates where id = :'m3'), 'expired', 'M3 is now expired');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set status = 'active' where id = %L$$, :'m3'), tests.claims(:'admin_id')),
  '23514', 'the admin cannot re-activate an expired mandate without a new expiry');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build') ->> 'reason'$$, :'k3', :'proj_a')),
  'mandate_expired', 'refused for a mandate in status expired');

select is((select phase::text from public.projects where id = :'proj_a'), 'idea', 'project A untouched');
select is((select phase::text from public.projects where id = :'proj_b'), 'idea', 'project B untouched');
select is((select count(*)::int from public.project_phase_history where project_id in (:'proj_a', :'proj_b')),
          0, 'no history row for any refusal');
select is((select count(*)::int from public.audit_log where occurred_at = now() and action = 'phase.set' and outcome = 'refused'),
          16, 'every refusal wrote a refused audit row');
select is((select array_agg(distinct reason order by reason) from public.audit_log
            where occurred_at = now() and action = 'phase.set' and outcome = 'refused'),
          array['capability_missing', 'invalid_evidence_url', 'invalid_note', 'key_revoked',
                'mandate_expired', 'mandate_paused', 'no_mandate', 'project_not_in_mandate', 'unknown_key'],
          'each refused row carries its reason');
select is((select actor_mandate_id::text || ' ' || project_id::text from public.audit_log
            where occurred_at = now() and action = 'phase.set' and reason = 'capability_missing'),
          :'m2' || ' ' || :'proj_a', 'a refused row names the mandate and the project asked for');

-- 2. who may call it ---------------------------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', format(
  $$select public.agent_set_phase(%L, %L, 'build')$$, :'k1', :'proj_a'), tests.claims(:'admin_id')),
  '42501', 'the admin session cannot call agent_set_phase');
select is(tests.sqlstate_as('anon', format(
  $$select public.agent_set_phase(%L, %L, 'build')$$, :'k1', :'proj_a')), '42501', 'anon cannot call it');

-- 3. allowed ------------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build', p_note => 'Schema done; next: gateway spike',
           p_evidence_url => 'https://github.com/example/app/pull/99',
           p_request_id => 'req-14-1')::text$$, :'k1', :'proj_a'))::jsonb - 'project_id',
  '{"ok": true, "from": "idea", "to": "build", "changed": true}'::jsonb,
  'allowed with phase.write on its own project');
select is((select phase::text || ' | ' || phase_note || ' | ' || phase_updated_by
             from public.projects where id = :'proj_a'),
          'build | Schema done; next: gateway spike | agent:test-phase', 'phase, note and actor are set');
select ok((select phase_updated_at = now() from public.projects where id = :'proj_a'), 'phase_updated_at is set');
select is((select format('%s>%s %s %s %s', from_phase, to_phase, actor, evidence_url, mandate_id)
             from public.project_phase_history where project_id = :'proj_a'),
          format('idea>build agent:test-phase https://github.com/example/app/pull/99 %s', :'m1'),
          'one history row: from, to, actor, evidence, mandate');
select is((select note from public.project_phase_history where project_id = :'proj_a'),
          'Schema done; next: gateway spike', 'the history row keeps the note of the moment');
select is((select format('%s %s %s %s %s', actor_kind, actor_key_prefix is not null, actor_mandate_id,
                         actor_agent_id, request_id)
             from public.audit_log where occurred_at = now() and action = 'phase.set' and outcome = 'allowed'),
          format('agent t %s %s req-14-1', :'m1', :'agent_id'), 'one allowed audit row naming key, mandate, agent');
select is((select metadata ->> 'from' || '>' || (metadata ->> 'to') from public.audit_log
            where occurred_at = now() and action = 'phase.set' and outcome = 'allowed'), 'idea>build', 'the audit row records the change');
select is(coalesce(current_setting('torrelume.phase_actor', true), ''), '',
          'the actor setting does not leak past the call');

-- Same phase again with a new note: allowed, no new history row (nothing moved).
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'build', p_note => 'Reviewing') ->> 'changed'$$, :'k1', :'proj_a')),
  'false', 'same phase: allowed, reported unchanged');
select is((select count(*)::int from public.project_phase_history where project_id = :'proj_a'), 1,
          'no history row when the phase did not move');
select is((select phase_note from public.projects where id = :'proj_a'), 'Reviewing', 'the note moved');

-- Pausing the mandate stops it immediately.
select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'test') ->> 'changed'$$, :'m1')), 'true', 'M1 paused');
select is(tests.value_as('service_role', format(
  $$select public.agent_set_phase(%L, %L, 'review') ->> 'reason'$$, :'k1', :'proj_a')),
  'mandate_paused', 'the same key is refused the moment its mandate is paused');

-- 4. other writers still leave history -----------------------------------------------------------------------
-- The admin through RLS: actor is owner, whatever phase_updated_by the client sends.
select is(tests.sqlstate_as('authenticated', format(
  $$update public.projects set phase = 'launch', phase_updated_by = 'agent:spoofed' where id = %L$$, :'proj_a'),
  tests.claims(:'admin_id')), '00000', 'the admin moves the phase directly');
select is((select phase_updated_by from public.projects where id = :'proj_a'), 'owner',
          'a client-sent phase_updated_by is overwritten');
select is((select format('%s>%s %s %s', from_phase, to_phase, actor, coalesce(evidence_url, '-'))
             from public.project_phase_history where project_id = :'proj_a' order by id desc limit 1),
          'build>launch owner -', 'the admin change has its history row');

-- Server code with the service role: actor system.
select is(tests.sqlstate_as('service_role', format(
  $$update public.projects set phase = 'maintain' where id = %L$$, :'proj_b')), '00000',
  'server code moves a phase');
select is((select actor from public.project_phase_history where project_id = :'proj_b'), 'system',
          'and its history row says system');

-- Non-phase edits do not touch phase bookkeeping.
update public.projects set name = 'Renamed' where id = :'proj_b';
select is((select count(*)::int from public.project_phase_history where project_id = :'proj_b'), 1,
          'renaming a project writes no history');

-- The table refuses a bad evidence link from any writer, not only through agent_set_phase.
select is(tests.sqlstate_as('supabase_admin', format(
  $$insert into public.project_phase_history (project_id, from_phase, to_phase, evidence_url, actor)
    values (%L, 'idea', 'build', E'https://x.y/\n<b>', 'system')$$, :'proj_b')), '23514',
  'project_phase_history refuses a link with whitespace or markup');

-- The history is read-only for everyone.
select is(tests.sqlstate_as('service_role', format(
  $$delete from public.project_phase_history where project_id = %L$$, :'proj_b')), '42501',
  'service_role cannot delete history');
select is(tests.sqlstate_as('authenticated', $$update public.project_phase_history set actor = 'x'$$,
                            tests.claims(:'admin_id')), '42501', 'the admin cannot rewrite history');

select * from finish();
rollback;
