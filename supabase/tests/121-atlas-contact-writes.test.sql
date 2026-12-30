-- 121 — Atlas may create and edit people (ADR-0027 D1/D2 + A5): `contacts:write` only on
-- Atlas's global key and only with `contacts:read` (the 112 guard, widened), every change of it
-- audited, no grant by the migration, the author column on contacts and organisations (default
-- 'owner', 'atlas' from the Agent API), the one-owner rule on addresses unchanged, browsers'
-- access unchanged (admin only), and the audit row the routes write through append_audit.
begin;
set local search_path = tests, public, extensions;
select plan(28);

-- 0. what the migration left ------------------------------------------------------------------------------
-- In a database in use these read the real keys: 121 grants nothing, so no key holds contacts:write
-- until the owner adds it; after that only Atlas's global key may.
select is((select count(*)::int from public.api_keys k
            where 'contacts:write' = any (k.scopes) and k.revoked_at is null
              and (k.mandate_id is not null
                   or not exists (select 1 from public.agents a where a.id = k.agent_id and a.slug = 'atlas'))),
          0, 'no live key other than Atlas''s global key holds contacts:write');
select is((select count(*)::int from public.contacts where created_by is null), 0,
          'every existing person has an author');

select tests.make_user('cw-admin@test.local', true) as admin_id \gset
select tests.make_user('cw-viewer@test.local', false) as viewer_id \gset
insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset
select tests.make_agent('cw-dev') as dev_agent \gset
select tests.make_project('cw-scopes') as proj \gset

insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('atlas-cw-test', tests.sha256('gsk_cwatlas'), 'gsk_cwat', '{agent:read,contacts:read}', :'atlas_agent')
returning id as atlas_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('dev-cw-test', tests.sha256('gsk_cwdev'), 'gsk_cwde', '{agent:read}', :'dev_agent')
returning id as dev_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes)
values ('noagent-cw-test', tests.sha256('gsk_cwnone'), 'gsk_cwno', '{agent:read}')
returning id as plain_key \gset

-- 1. shape --------------------------------------------------------------------------------------------------
select is((select column_default from information_schema.columns
            where table_schema = 'public' and table_name = 'contacts' and column_name = 'created_by'),
          '''owner''::text', 'contacts.created_by defaults to owner');
select is((select column_default from information_schema.columns
            where table_schema = 'public' and table_name = 'organizations' and column_name = 'created_by'),
          '''owner''::text', 'organizations.created_by defaults to owner');
select is((select count(*)::int from pg_proc
            where proname in ('api_keys_crm_scopes_guard', 'api_keys_crm_scopes_audit')
              and pronamespace = 'public'::regnamespace and prosecdef and proconfig @> array['search_path=""']),
          2, 'both trigger functions are still security definer with an empty search_path');
select is((select string_agg(r || ':' || f, ',')
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.api_keys_crm_scopes_guard()', 'public.api_keys_crm_scopes_audit()']) f
            where has_function_privilege(r, f, 'EXECUTE')),
          null, 'no API role may execute either trigger function');

-- 2. only Atlas's global key may hold contacts:write ---------------------------------------------------------
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{contacts:read,contacts:write}' where id = %L$$, :'dev_key')),
          '42501', 'another agent''s key cannot get contacts:write');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{contacts:read,contacts:write}' where id = %L$$, :'plain_key')),
          '42501', 'a key with no agent cannot get contacts:write');
select is(tests.sqlstate_as('postgres', format(
            $$insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
              values ('dev-cw-2', %L, 'gsk_cwd2', '{contacts:read,contacts:write}', %L)$$, tests.sha256('gsk_cwdev2'), :'dev_agent')),
          '42501', 'a new key for another agent cannot be created with contacts:write');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = '{agent:read,contacts:write}' where id = %L$$, :'atlas_key')),
          '23514', 'contacts:write without contacts:read is refused, even on Atlas''s key');
select is(tests.sqlstate_as('authenticated', format($$update public.api_keys set scopes = scopes || '{contacts:write}' where id = %L$$, :'dev_key'),
                            tests.claims(:'admin_id')), '42501', 'not even the owner''s session puts it on another agent''s key');

update public.api_keys set scopes = scopes || '{contacts:write}' where id = :'atlas_key';
select ok((select scopes @> '{contacts:read,contacts:write}' from public.api_keys where id = :'atlas_key'),
          'Atlas''s global key takes contacts:write next to contacts:read');
select is((select metadata ->> 'to' from public.audit_log where action = 'api_key.crm_scopes'
            and resource = 'api_key:' || :'atlas_key' order by id desc limit 1),
          '["contacts:read", "contacts:write"]', 'the grant is audited with the exact values');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = array_remove(scopes, 'contacts:read') where id = %L$$, :'atlas_key')),
          '23514', 'contacts:read cannot be taken away while contacts:write stays');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set agent_id = %L where id = %L$$, :'dev_agent', :'atlas_key')),
          '42501', 'the key cannot be moved to another agent while it holds contacts:write');
update public.api_keys set scopes = array_remove(scopes, 'contacts:write') where id = :'atlas_key';
select is((select metadata ->> 'to' from public.audit_log where action = 'api_key.crm_scopes'
            and resource = 'api_key:' || :'atlas_key' order by id desc limit 1),
          '["contacts:read"]', 'taking contacts:write away is audited too');

select tests.mint(tests.make_mandate(:'atlas_agent', array[:'proj']::uuid[], '{task.read}'), :'admin_id') as mandate_plain \gset
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = '{contacts:read,contacts:write}' where key_hash = %L$$,
                                                 tests.sha256(:'mandate_plain'))),
          '42501', 'a mandate key of Atlas cannot hold contacts:write');
-- 112's rule is untouched by the rewrite.
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = '{agent:read,interactions:write}' where id = %L$$, :'atlas_key')),
          '23514', 'interactions:write without contacts:read is still refused (112)');

-- 3. what POST/PATCH /api/agent/contacts write, as service_role ----------------------------------------------
select is(tests.value_as('service_role',
            $$with o as (insert into public.organizations (name, created_by) values ('Quillfern Press CW', 'atlas') returning id),
                   c as (insert into public.contacts (name, organization_id, phones, notes_md, created_by)
                         select 'Nora CW', o.id, '{+351 900 000 001}', 'Atlas, 2026-12-11: conheci na obra.', 'atlas' from o
                         returning created_by)
              select created_by from c$$),
          'atlas', 'service_role writes a person and an organisation by Atlas');
select is(tests.sqlstate_as('service_role', $$insert into public.contacts (name, created_by) values ('X', 'Atlas!')$$),
          '23514', 'an author outside the slug shape is refused');
select is(tests.value_as('authenticated', $$with c as (insert into public.contacts (name) values ('Pelo Alex CW') returning created_by) select created_by from c$$,
                         tests.claims(:'admin_id')),
          'owner', 'a person the owner adds (no author sent) reads owner');
insert into public.contacts (id, name) values ('c1230000-0000-4000-8000-000000000001', 'Dono CW');
insert into public.contact_emails (email, contact_id, is_primary)
values ('dono-cw@exemplo.example', 'c1230000-0000-4000-8000-000000000001', true);
select is(tests.sqlstate_as('service_role',
            $$with c as (insert into public.contacts (name, created_by) values ('Outro CW', 'atlas') returning id)
              insert into public.contact_emails (email, contact_id) select 'dono-cw@exemplo.example', c.id from c$$),
          '23505', 'an address someone owns is refused (D2): the route answers 409, nothing moves');
select is(tests.sqlstate_as('service_role',
            $$insert into public.contacts (id, name, created_by) values ('c1230000-0000-4000-8000-000000000001', 'Replay CW', 'atlas')$$),
          '23505', 'a second insert with the same id (the idempotent create''s replay) hits the primary key');

-- 4. the audit row the routes write ----------------------------------------------------------------------------
select ok(has_function_privilege('service_role',
            'public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)', 'EXECUTE')
          and not has_function_privilege('authenticated',
            'public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)', 'EXECUTE'),
          'append_audit: service_role only (the Agent API''s path)');
select tests.value_as('service_role', format(
         $$select public.append_audit('agent', 'contact.create', 'allowed', null, null, %L,
                                      'contact:c1230000-0000-4000-8000-000000000001', null, null, null, null,
                                      '{"via":"agent_api","fields":["name"]}'::jsonb)$$, :'atlas_agent')) as audit_id \gset
select is((select a.action || ':' || a.actor_kind || ':' || a.resource || ':' || a.actor_agent_id
             from public.audit_log a where a.id::text = :'audit_id'),
          'contact.create:agent:contact:c1230000-0000-4000-8000-000000000001:' || :'atlas_agent',
          'service_role writes the contact.create row, by the atlas agent');

-- 5. browsers: unchanged (103) ----------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', 'select created_by from public.contacts limit 1'), '42501', 'anon still reads no contact');
select is(tests.value_as('authenticated', $$select count(*) from public.contacts where created_by = 'atlas'$$,
                         tests.claims(:'viewer_id')), '0', 'a non-admin still sees no person, Atlas''s included');
select is((select string_agg(polname, ',') from pg_policy where polrelid = 'public.contacts'::regclass
              and polname not like 'member%'),
          'admin_all', 'contacts keeps the one admin_all policy (the member_* ones: 160)');

select * from finish();
rollback;
