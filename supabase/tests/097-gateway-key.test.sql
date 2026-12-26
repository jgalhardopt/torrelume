-- The gateway key of a mandate (migration 073), after the real hardening script:
--   1. mandate_bind_gateway_key is the owner's alone: anon, service_role, the sentinel, the gateway role
--      and a signed-in non-admin are refused, and nothing is bound;
--   2. the admin binds an api mandate's virtual-key id once, audited (the id, never a key value), and
--      the ledger's gateway_key_context resolves it;
--   3. the same id again changes nothing; a different id is already_bound; an id another mandate holds
--      is gateway_key_in_use; a subscription mandate, a revoked one, an unknown one and a malformed id
--      (or a key value sent by mistake) are refused, each refusal audited;
--   4. §4b of the hardening script: authenticated keeps EXECUTE (allowlisted), nobody else has it, and the repair
--      revokes a stray grant.
begin;
set local search_path = tests, public, extensions;
select plan(41);
-- Only this file's audit rows: a database in use already holds refused and allowed rows of its own,
-- and audit_log can never be emptied.
select coalesce(max(id), 0) as audit0 from public.audit_log \gset

select tests.make_user('gk-admin@test.local', true) as admin_id \gset
select tests.make_user('gk-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-gk') as agent_id \gset
select tests.make_project('test-gk-a') as proj_a \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_api \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_api2 \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_paused \gset
update public.mandates set status = 'paused', paused_reason = 'test pause' where id = :'m_paused';
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_rev \gset
update public.mandates set status = 'revoked', paused_reason = 'test revoke' where id = :'m_rev';
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read}', '{claude-opus-5-5}')
returning id as m_sub \gset

-- Bifrost's ids are UUIDs; the value is "sk-bf-" + a UUID. Placeholders, never real keys.
select 'aa5e3b67-0000-4000-8000-000000000971' as vk_a \gset
select 'aa5e3b67-0000-4000-8000-000000000972' as vk_b \gset
select 'aa5e3b67-0000-4000-8000-000000000973' as vk_p \gset
-- In two parts, so that no scanner takes it for a key.
select 'sk-bf-' || '00000000-0000-4000-8000-0000000097ff' as vk_value \gset

-- 0. shape -----------------------------------------------------------------------------------------------
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p
            where p.oid = 'public.mandate_bind_gateway_key(uuid, text)'::regprocedure),
          'mandate_bind_gateway_key is security definer with search_path = ''''');

-- 1. who may call it -------------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', format('select public.mandate_bind_gateway_key(%L, %L)', :'m_api', :'vk_a')),
          '42501', 'anon cannot bind');
select is(tests.sqlstate_as('service_role', format('select public.mandate_bind_gateway_key(%L, %L)', :'m_api', :'vk_a')),
          '42501', 'server code (service_role) cannot bind');
select is(tests.sqlstate_as('torrelume_sentinel', format('select public.mandate_bind_gateway_key(%L, %L)', :'m_api', :'vk_a')),
          '42501', 'the sentinel cannot bind (it never grants)');
select is(tests.sqlstate_as('torrelume_gateway', format('select public.mandate_bind_gateway_key(%L, %L)', :'m_api', :'vk_a')),
          '42501', 'nor the gateway role');
select is(tests.error_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L)', :'m_api', :'vk_a'),
                         tests.claims(:'viewer_id')),
          '42501 mandate_bind_gateway_key: an admin session is required',
          'a signed-in non-admin is refused (42501)');
select is((select gateway_key_id from public.mandates where id = :'m_api'), null, 'and nothing is bound');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log where action = 'mandate.gateway_key_bound'), 0,
          'and no audit row came from a refused caller');

-- 2. the admin binds once ---------------------------------------------------------------------------------
select tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L)::text', :'m_api', :'vk_a'),
                      tests.claims(:'admin_id')) as bound \gset
select is(:'bound'::jsonb ->> 'ok', 'true', 'the admin binds an api mandate''s gateway key id');
select is(:'bound'::jsonb ->> 'changed', 'true', 'changed: true');
select is((select gateway_key_id from public.mandates where id = :'m_api'), :'vk_a', 'the id is on the mandate');
select is((select format('%s|%s|%s', outcome, actor_kind, metadata ->> 'gateway_key_id') from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mandate.gateway_key_bound' and resource = 'mandate:' || :'m_api'),
          'allowed|owner|' || :'vk_a', 'one mandate.gateway_key_bound row: allowed, the owner, the id');
select is((select metadata ->> 'agent_id' from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mandate.gateway_key_bound' and resource = 'mandate:' || :'m_api'),
          :'agent_id', 'it names the agent');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mandate.update' and resource = 'mandate:' || :'m_api'
              and metadata #>> '{gateway_key_id,to}' = :'vk_a'), 1,
          'the mandates trigger records the column change too');
select is(public.gateway_key_context(:'vk_a') ->> 'mandate_id', :'m_api',
          'the ledger''s gateway_key_context resolves the bound id to its mandate');
select is(public.gateway_key_context(:'vk_a') ->> 'meter', 'api', 'on the api meter');

-- 3. once only, and the refusals ---------------------------------------------------------------------------
select tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L)::text', :'m_api', :'vk_a'),
                      tests.claims(:'admin_id')) as again \gset
select is(format('%s|%s', :'again'::jsonb ->> 'ok', :'again'::jsonb ->> 'changed'), 'true|false',
          'the same id again: ok, changed false');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mandate.gateway_key_bound' and resource = 'mandate:' || :'m_api'), 1,
          'and no second audit row');

select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_api', :'vk_b', 'reason'),
                         tests.claims(:'admin_id')), 'already_bound', 'a different id: already_bound');
select is((select gateway_key_id from public.mandates where id = :'m_api'), :'vk_a', 'the first id stays');
select is((select format('%s|%s|%s', outcome, reason, metadata ->> 'gateway_key_id') from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mandate.gateway_key_bound' and resource = 'mandate:' || :'m_api' and outcome = 'refused'),
          'refused|already_bound|' || :'vk_b', 'the refusal is audited (returned, not raised)');

select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_api2', :'vk_a', 'reason'),
                         tests.claims(:'admin_id')), 'gateway_key_in_use', 'an id another mandate holds: gateway_key_in_use');
select is((select gateway_key_id from public.mandates where id = :'m_api2'), null, 'that mandate stays unbound');

select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_sub', :'vk_b', 'reason'),
                         tests.claims(:'admin_id')), 'not_api_meter', 'a subscription mandate has no gateway key');
select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_rev', :'vk_b', 'reason'),
                         tests.claims(:'admin_id')), 'mandate_revoked', 'a revoked mandate is refused');
select is((select format('%s|%s', count(*), max(gateway_key_id)) from public.mandates
            where id in (:'m_sub', :'m_rev') and gateway_key_id is not null), '0|',
          'neither got the id');
select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', gen_random_uuid(), :'vk_b', 'reason'),
                         tests.claims(:'admin_id')), 'not_found', 'an unknown mandate: not_found');

select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_api2', '', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_gateway_key_id', 'an empty id is refused');
select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_api2', 'vk one', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_gateway_key_id', 'an id with whitespace is refused (the column rule)');
select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_api2', repeat('x', 201), 'reason'),
                         tests.claims(:'admin_id')), 'invalid_gateway_key_id', 'an id over 200 characters is refused');
select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, null) ->> %L', :'m_api2', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_gateway_key_id', 'a null id is refused');
select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_api2', :'vk_value', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_gateway_key_id', 'a key value sent as the id is refused');
select is((select gateway_key_id from public.mandates where id = :'m_api2'), null, 'still unbound');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where action = 'mandate.gateway_key_bound' and outcome = 'refused' and reason = 'invalid_gateway_key_id'
              and resource = 'mandate:' || :'m_api2'), 5, 'each malformed id is audited as a refusal');
select is((select count(*)::int from (select * from public.audit_log where id > :audit0) audit_log
            where (metadata::text like '%sk-bf-%' or coalesce(reason, '') like '%sk-bf-%')
              and resource like 'mandate:%'), 0,
          'no audit row anywhere carries a gateway key value');

select is(tests.value_as('authenticated', format('select public.mandate_bind_gateway_key(%L, %L) ->> %L', :'m_paused', :'vk_p', 'changed'),
                         tests.claims(:'admin_id')), 'true', 'a paused api mandate can be bound (resume enables it)');

-- 4. §4b of the hardening script ---------------------------------------------------------------------------
select is(torrelume_guard.check_hardening(), 'ok', 'harden self-check: ok with 073 applied');
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 0,
          'no function in public is executable by PUBLIC, anon or authenticated outside the allowlist');
select is(coalesce((select array_agg(r order by r)
                      from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel',
                                        'public', 'service_role']) r
                     where has_function_privilege(r, 'public.mandate_bind_gateway_key(uuid, text)', 'EXECUTE')), '{}'),
          array['authenticated'], 'after harden, exactly authenticated executes mandate_bind_gateway_key');
grant execute on function public.mandate_bind_gateway_key(uuid, text) to anon;
select is(torrelume_guard.repair_public_execute(), 1, 'a grant to anon is a violation the repair revokes');
select ok(has_function_privilege('authenticated', 'public.mandate_bind_gateway_key(uuid, text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.mandate_bind_gateway_key(uuid, text)', 'EXECUTE'),
          'authenticated keeps it (allowlisted), anon does not');

select * from finish();
rollback;
