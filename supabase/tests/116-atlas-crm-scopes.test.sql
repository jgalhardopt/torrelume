-- 112 — Atlas and the contacts (ADR-0027 D1/D5 + A3): `contacts:read` and
-- `interactions:write` only on Atlas's global key, every change audited, the migration's grant
-- landed only there, `interactions` on the Realtime publication, and Atlas's conversation row
-- (source and author `atlas`, its own summary column) accepted by the table.
begin;
set local search_path = tests, public, extensions;
select plan(22);

-- 0. what the migration left (before this test adds keys) ------------------------------------------------
-- In a database in use these read the real keys: the grant reached Atlas's live global key and nothing
-- else. On a fresh test database there is no such key and both hold trivially.
select is((select count(*)::int from public.api_keys k
            where k.scopes && array['contacts:read', 'interactions:write']
              and k.revoked_at is null
              and (k.mandate_id is not null
                   or not exists (select 1 from public.agents a where a.id = k.agent_id and a.slug = 'atlas'))),
          0, 'no live key other than Atlas''s global key holds a contacts scope');
select is((select count(*)::int from public.api_keys k join public.agents a on a.id = k.agent_id
            where a.slug = 'atlas' and k.mandate_id is null and k.revoked_at is null
              and not (k.scopes @> array['contacts:read', 'interactions:write'])),
          0, 'every live global key of Atlas holds both scopes after the migration');

select tests.make_user('crm-admin@test.local', true) as admin_id \gset
insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset
select tests.make_agent('crm-dev') as dev_agent \gset
select tests.make_project('crm-scopes') as proj \gset

insert into public.api_keys (name, key_hash, key_prefix, scopes)
values ('atlas-crm-test', tests.sha256('gsk_crmatlas'), 'gsk_crma', '{agent:read,agent:act}')
returning id as atlas_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('dev-crm-test', tests.sha256('gsk_crmdev'), 'gsk_crmd', '{agent:read}', :'dev_agent')
returning id as dev_key \gset

-- 1. shape --------------------------------------------------------------------------------------------------
select is((select count(*)::int from pg_proc
            where proname in ('api_keys_crm_scopes_guard', 'api_keys_crm_scopes_audit')
              and pronamespace = 'public'::regnamespace and prosecdef and proconfig @> array['search_path=""']),
          2, 'both trigger functions are security definer with an empty search_path');
select is((select string_agg(r || ':' || f, ',')
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.api_keys_crm_scopes_guard()', 'public.api_keys_crm_scopes_audit()']) f
            where has_function_privilege(r, f, 'EXECUTE')),
          null, 'no API role may execute either trigger function');
select is((select string_agg(tgname, ',' order by tgname) from pg_trigger
            where tgrelid = 'public.api_keys'::regclass and tgname like 'api_keys_crm_scopes_%'),
          'api_keys_crm_scopes_audit,api_keys_crm_scopes_guard', 'both triggers are on api_keys');

-- 2. only Atlas's global key may hold a contacts scope ------------------------------------------------------
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{contacts:read}' where id = %L$$, :'dev_key')),
          '42501', 'another agent''s key cannot get contacts:read');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{interactions:write,contacts:read}' where id = %L$$, :'dev_key')),
          '42501', 'another agent''s key cannot get interactions:write');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{contacts:read}' where id = %L$$, :'atlas_key')),
          '42501', 'a key with no agent cannot get contacts:read');
select is(tests.sqlstate_as('postgres', format(
            $$insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
              values ('dev-2', %L, 'gsk_crd2', '{contacts:read}', %L)$$, tests.sha256('gsk_crmdev2'), :'dev_agent')),
          '42501', 'a new key for another agent cannot be created with contacts:read');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set agent_id = %L, scopes = scopes || '{interactions:write}' where id = %L$$, :'atlas_agent', :'atlas_key')),
          '23514', 'interactions:write without contacts:read is refused');

update public.api_keys set agent_id = :'atlas_agent',
                           scopes = scopes || '{contacts:read,interactions:write}'
 where id = :'atlas_key';
select ok((select scopes @> '{contacts:read,interactions:write}' from public.api_keys where id = :'atlas_key'),
          'Atlas''s global key takes both scopes');
select is((select metadata ->> 'to' from public.audit_log where action = 'api_key.crm_scopes'
            and resource = 'api_key:' || :'atlas_key' order by id desc limit 1),
          '["contacts:read", "interactions:write"]', 'the scope change is audited with the exact values');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set agent_id = %L where id = %L$$, :'dev_agent', :'atlas_key')),
          '42501', 'the key cannot be moved to another agent while it holds the scopes');
select is(tests.sqlstate_as('authenticated', format($$update public.api_keys set scopes = scopes || '{contacts:read}' where id = %L$$, :'dev_key'),
                            tests.claims(:'admin_id')), '42501', 'not even the owner''s session puts it on another agent''s key');
update public.api_keys set scopes = array_remove(scopes, 'interactions:write') where id = :'atlas_key';
select is((select metadata ->> 'to' from public.audit_log where action = 'api_key.crm_scopes'
            and resource = 'api_key:' || :'atlas_key' order by id desc limit 1),
          '["contacts:read"]', 'taking a scope away is audited too');
select is((select count(*)::int from public.audit_log where action = 'api_key.crm_scopes'
            and resource = 'api_key:' || :'dev_key'), 0, 'a refused change leaves no audit row');

-- A mandate key: refused by the guard before the "mandate keys are unscoped" check.
select tests.mint(tests.make_mandate(:'atlas_agent', array[:'proj']::uuid[], '{task.read}'), :'admin_id') as mandate_plain \gset
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = '{contacts:read}' where key_hash = %L$$,
                                                 tests.sha256(:'mandate_plain'))),
          '42501', 'a mandate key of Atlas cannot hold contacts:read');

-- 3. Realtime ------------------------------------------------------------------------------------------------
select ok(exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'interactions'),
          'interactions is in the supabase_realtime publication');

-- 4. Atlas's conversation row (what POST /api/agent/interactions writes, as service_role) ----------------------
select is(tests.value_as('service_role', format(
            $$with i as (insert into public.interactions (kind, direction, outcome, subject, ai_summary_md,
                                                          next_step, next_step_due, project_id, source, created_by)
                         values ('call', 'out', 'connected', 'Orçamento',
                                 E'Assunto: Orçamento\nO que se falou: prazos\nDecisões: —\nPróximo passo: enviar orçamento',
                                 'Tom manda o orçamento', current_date + 2, %L, 'atlas', 'atlas')
                         returning source, created_by, summary_md is null as no_owner)
              select source || ':' || created_by || ':' || no_owner from i$$, :'proj')),
          'atlas:atlas:true', 'service_role writes an Atlas call: source and author atlas, the owner''s summary empty');
select is(tests.sqlstate_as('service_role', format(
            $$insert into public.interactions (kind, direction, project_id, source, created_by)
              values ('call', 'out', %L, 'bot', 'atlas')$$, :'proj')),
          '23514', 'an unknown source is refused');
select is(tests.sqlstate_as('service_role',
            $$insert into public.interactions (kind, source, created_by) values ('call', 'atlas', 'atlas')$$),
          '23514', 'a call without a direction is refused (the route mirrors this as a 422)');
select is(tests.sqlstate_as('service_role',
            $$insert into public.interactions (kind, outcome, source, created_by) values ('meeting', 'busy', 'atlas', 'atlas')$$),
          '23514', 'an outcome on a meeting is refused');

select * from finish();
rollback;
