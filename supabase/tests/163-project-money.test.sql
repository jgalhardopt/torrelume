-- ADR-0032 D5, D5a — money apart: who reads it is in the matrix (160); here are the paths around the tables. The amount
-- 48213.77 is planted in every place that is filed under Money, and must come out of none of the others.
begin;
set local search_path = tests, public, extensions;
select plan(66);

select tests.make_user('money-owner@test.local', true) as owner_id \gset
select tests.make_user('money-acc@test.local', false) as acc \gset
select tests.make_user('money-dev@test.local', false) as dev \gset
update public.profiles set role = 'member' where id in (:'acc', :'dev');
select tests.make_project('money-a') as a \gset
select tests.make_project('money-b') as b \gset
insert into public.access_grants (profile_id, project_id, work, docs, money, preset) values (:'acc', :'a', 'read', 'read', 'write', 'accounts');
insert into public.access_grants (profile_id, project_id, lead, work, docs, clients, preset) values (:'dev', :'a', true, 'write', 'write', 'write', 'lead');

create function pg_temp.reads(p_user uuid, p_sql text) returns text language sql as
  $$ select tests.value_as('authenticated', p_sql, tests.claims(p_user)) $$;
create function pg_temp.does(p_user uuid, p_sql text) returns text language sql as
  $$ select tests.error_as('authenticated', p_sql, tests.claims(p_user)) $$;

-- 1. the tables ---------------------------------------------------------------------------------------------------
select is(pg_temp.does(:'acc', format($$insert into public.project_money (project_id, agreed_value, note_md) values (%L, 48213.77, 'half up front: 24106.89')
            on conflict (project_id) do update set agreed_value = excluded.agreed_value$$, :'a')), 'ok', 'accounts writes the value');
select is(pg_temp.does(:'acc', format($$insert into public.project_money_lines (project_id, kind, status, label, amount, created_by) values
            (%1$L, 'income', 'paid', 'first half', 24106.89, 'owner'), (%1$L, 'income', 'invoiced', 'second half', 24106.88, 'owner'),
            (%1$L, 'cost', 'planned', 'hosting', 300, 'owner')$$, :'a')), 'ok', 'and the lines');
select is((select count(*)::int from public.project_money_lines where created_by = 'person:' || :'acc'), 3, 'in their own name, whatever they sent');
select is(pg_temp.does(:'acc', format($$update public.project_money_lines set project_id = %L$$, :'b')) ~ '^42501', true, 'a line does not move to another project');
-- as the app saves the value: the same statement whether there is a row or not
select is(pg_temp.does(p, format($$insert into public.project_money (project_id, currency, agreed_value, note_md) values (%L, 'EUR', 48213.77, 'half up front: 24106.89')
            on conflict (project_id) do update set currency = excluded.currency, agreed_value = excluded.agreed_value, note_md = excluded.note_md$$, :'a')) ~ want, true, what)
  from (values (:'acc'::uuid, '^ok$', 'accounts saves the value again'), (:'dev'::uuid, '^42501', 'who leads the project does not')) c (p, want, what);
select is(pg_temp.does(:'acc', format($$insert into public.project_money (project_id, agreed_value) values (%L, 1) on conflict (project_id) do update set agreed_value = 1$$, :'b')) ~ '^42501', true, 'nor accounts on a project they do not have');
select is(pg_temp.reads(:'dev', 'select (select count(*) from public.project_money) + (select count(*) from public.project_money_lines)'), '0',
          'who leads the project sees no money unless it is given');
select is(pg_temp.does(:'dev', format($$insert into public.project_money_lines (project_id, kind, label, amount) values (%L, 'cost', 'x', 1)$$, :'a')) ~ '^42501', true, 'and writes none');
select throws_ok(format($$insert into public.project_money_lines (project_id, kind, label, amount, status, paid_on) values (%L, 'cost', 'x', 1, 'planned', current_date)$$, :'a'),
                 '23514', null, 'a date of payment needs a payment');
insert into public.project_money (project_id, agreed_value) values (:'b', 9000);
select is(pg_temp.reads(:'acc', 'select string_agg(agreed_value::text, '','') from public.project_money'), '48213.77', 'accounts sees the project it has, not the other');
select ok(not has_table_privilege('service_role', 'public.project_money', 'SELECT') and not has_table_privilege('service_role', 'public.project_money_lines', 'SELECT')
          and not has_table_privilege('service_role', 'public.atlas_money_shown', 'SELECT'), 'server code without a person has no way to the tables');
select is((select count(*)::int from pg_publication_tables where tablename like '%money%'), 0, 'no money table sends live changes');

-- 2. notes and reports filed under Money -----------------------------------------------------------------------------
insert into public.project_notes (project_id, body_md) values (:'a', 'ordinary note');
insert into public.project_notes (project_id, body_md, is_money) values (:'a', 'agreed on 48213.77', true) returning id as money_note \gset
select is(pg_temp.reads(:'dev', 'select string_agg(body_md, '','') from public.project_notes'), 'ordinary note', 'Documents does not open a note filed under Money');
select is(pg_temp.reads(:'acc', 'select count(*) from public.project_notes'), '2', 'Documents and Money open both');
update public.access_grants set docs = 'none' where profile_id = :'acc';
select is(pg_temp.reads(:'acc', 'select string_agg(body_md, '','') from public.project_notes'), 'agreed on 48213.77', 'Money alone opens only that one');
select is(pg_temp.does(:'acc', format($$insert into public.project_notes (project_id, body_md, is_money) values (%L, 'mine', true)$$, :'a')), 'ok', 'and writes there');
select is(pg_temp.does(:'acc', format($$insert into public.project_notes (project_id, body_md) values (%L, 'mine')$$, :'a')) ~ '^42501', true, 'not among the documents');
select is(pg_temp.does(:'acc', $$update public.project_notes set is_money = false where body_md = 'mine'$$) ~ '^42501', true, 'nor moves a note there');
select is(pg_temp.does(:'dev', format($$insert into public.project_notes (project_id, body_md, is_money) values (%L, 'x', true)$$, :'a')) ~ '^42501', true, 'a lead files nothing under Money');

insert into public.reports (project_id, title, body_md, author_kind) values (:'a', 'Plan', 'text', 'owner');
insert into public.reports (project_id, title, body_md, author_kind) values (:'a', 'Offer 1', '48213.77', 'owner') returning id as offer1, series_id as offer \gset
insert into public.reports (project_id, series_id, version, title, body_md, author_kind) values (:'a', :'offer', 2, 'Offer 2', '48213.77', 'owner') returning id as offer2 \gset
update public.reports set superseded_by = :'offer2' where id = :'offer1';
select is(pg_temp.reads(:'dev', 'select count(*) from public.reports'), '3', 'three reports among the documents');
update public.reports set is_money = true where id = :'offer2';
select is((select count(*)::int from public.reports where series_id = :'offer' and is_money), 2, 'one version filed files them all');
insert into public.reports (project_id, series_id, version, title, body_md, author_kind) values (:'a', :'offer', 3, 'Offer 3', '48213.77', 'owner');
select is((select is_money from public.reports where title = 'Offer 3'), true, 'and the next one');
select is(pg_temp.reads(:'dev', 'select string_agg(title, '','') from public.reports'), 'Plan', 'the others are gone for who has no Money');
select is(pg_temp.reads(:'acc', 'select count(*) from public.reports'), '3', 'and there for who has');

-- 3. agents ---------------------------------------------------------------------------------------------------------------
select tests.make_agent('money-worker') as worker \gset
select tests.make_mandate(:'worker', array[:'a']::uuid[], '{project.read,task.read,task.write,note.write,report.write,phase.write,approval.request,session.open}') as mandate \gset
select tests.mint(:'mandate', :'owner_id') as key \gset
select public.agent_project_get(tests.sha256(:'key'), :'a')::text as got \gset
select ok(:'got' like '%"title": "Plan"%', 'an agent reads the project and its reports');
select ok(:'got' not like '%Offer%' and :'got' not like '%48213%' and :'got' not like '%24106%', 'but nothing that is filed under Money');
select ok(public.agent_project_get(tests.sha256(:'key'), null)::text not like '%48213%', 'nor in the list of projects');
select is((select count(*)::int from unnest(enum_range(null::public.mandate_capability)) c where c::text like '%money%'), 0, 'no capability gives money');

-- 4. Atlas answers for a person ----------------------------------------------------------------------------------------------
insert into public.agents (slug, name, kind) values ('atlas', 'Atlas', 'ai') on conflict (slug) do nothing;
select id as atlas from public.agents where slug = 'atlas' \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id) values ('money-atlas', md5('money-atlas') || md5('163'), 'gsk_mony', '{agent:read,agent:act}', :'atlas') returning id as atlas_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id) values ('money-other', md5('money-other') || md5('163'), 'gsk_othr', '{agent:read}', :'worker') returning id as other_key \gset
create function pg_temp.asks(p_key uuid, p_person uuid, p_project uuid default null) returns jsonb language sql as
  $$ select tests.value_as('service_role', format('select public.atlas_money_read(%L, %L, %L)', p_key, p_person, p_project))::jsonb $$;
select is(pg_temp.asks(:'atlas_key', :'owner_id', :'a') ->> 'reason', 'money_not_allowed', 'off until the owner allows it');
select is(pg_temp.does(:'acc', 'select public.atlas_money_access(true)') ~ '^42501', true, 'nobody else can allow it');
select throws_ok(format($$update public.api_keys set scopes = scopes || '{money:read}' where id = %L$$, :'other_key'), '42501', null, 'no other key can hold the scope');
select cmp_ok(pg_temp.reads(:'owner_id', 'select public.atlas_money_access(true)')::int, '>=', 1, 'the owner allows it');
select is(pg_temp.reads(:'owner_id', 'select public.atlas_money_access(true)'), '0', 'a second time changes nothing');
select is(pg_temp.asks(:'atlas_key', :'owner_id', :'a') #>> '{projects,0,agreed_value}', '48213.77', 'asked by the owner: the value');
select is(pg_temp.asks(:'atlas_key', :'owner_id', :'a') #> '{projects,0,income}', '{"planned": 0, "invoiced": 24106.88, "paid": 24106.89}'::jsonb, 'and what is paid and still to come');
select is(jsonb_array_length(pg_temp.asks(:'atlas_key', :'owner_id', :'a') #> '{projects,0,lines}'), 3, 'line by line');
select is(pg_temp.asks(:'atlas_key', :'owner_id') #>> '{projects,0,lines}', null, 'over all projects: totals only');
select ok(jsonb_array_length(pg_temp.asks(:'atlas_key', :'owner_id') -> 'projects') >= 2, 'the owner''s totals cover every project');
select is(jsonb_array_length(pg_temp.asks(:'atlas_key', :'acc') -> 'projects'), 1, 'asked by accounts: their one project');
update public.projects set archived_at = now() where id = :'b';
select is(pg_temp.asks(:'atlas_key', :'owner_id', :'b') #>> '{projects,0,project,archived}', 'true', 'an archived project still answers, and says so');
select ok(pg_temp.asks(:'atlas_key', :'owner_id')::text like '%9000%', 'and counts in the totals');
update public.projects set archived_at = null where id = :'b';
select is(pg_temp.asks(:'atlas_key', :'acc', :'b') ->> 'reason', 'nothing_to_see', 'and not the other');
select is(pg_temp.asks(:'atlas_key', :'dev', :'a') ->> 'reason', 'nothing_to_see', 'asked by the lead without Money: nothing');
select is(pg_temp.asks(:'atlas_key', :'dev', gen_random_uuid()) ->> 'reason', 'nothing_to_see', 'the same answer as for a project that is not there');
select is(pg_temp.asks(:'atlas_key', null, :'a') ->> 'reason', 'no_person', 'asked by nobody: nothing');
select is(pg_temp.asks(:'other_key', :'owner_id', :'a') ->> 'reason', 'money_not_allowed', 'another key: nothing, whoever it names');
select is(tests.sqlstate_as('authenticated', format('select public.atlas_money_read(%L, %L)', :'atlas_key', :'owner_id'), tests.claims(:'acc')), '42501', 'a person cannot call it');
update public.api_keys set suspended_at = now() where id = :'atlas_key';
select is(pg_temp.asks(:'atlas_key', :'owner_id', :'a') ->> 'reason', 'money_not_allowed', 'after "Stop everything": nothing');
update public.api_keys set suspended_at = null where id = :'atlas_key';

-- 5. what it was given is remembered for a day --------------------------------------------------------------------------------
select ok((select array[48213.77, 24106.89, 24106.88, 300, 9000]::numeric[] <@ public.atlas_money_recent(:'atlas_key')), 'every amount that was read');
select ok((select not (3::numeric = any (public.atlas_money_recent(:'atlas_key')))), 'not the number of lines');
select is(tests.sqlstate_as('service_role', format('select public.atlas_money_remember(%L, %L, %L)', :'atlas_key', :'owner_id', '{1250.5,0}')), '00000', 'one that stood in a note');
select ok((select 1250.5 = any (public.atlas_money_recent(:'atlas_key')) and not (0 = any (public.atlas_money_recent(:'atlas_key')))), 'is remembered as well');
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id) values ('money-atlas-2', md5('money-atlas-2') || md5('163'), 'gsk_mon2', '{agent:act}', :'atlas') returning id as atlas_key2 \gset
select is(public.atlas_money_recent(:'atlas_key2') @> array[48213.77], true, 'a new key does not make Atlas forget');
select is(public.atlas_money_recent(:'other_key'), '{}'::numeric[], 'another agent was told nothing');
update public.atlas_money_shown set shown_at = now() - interval '25 hours';
select is(public.atlas_money_recent(:'atlas_key'), '{}'::numeric[], 'and no longer than that');

-- 6. on record, without the amounts ------------------------------------------------------------------------------------------------
select is((select count(*)::int from public.audit_log where action = 'money.insert' and project_id = :'a' and metadata ->> 'person' = :'acc'), 4, 'who wrote money');
select is((select count(*)::int from public.audit_log where action = 'money.read' and outcome = 'refused' and metadata ->> 'person' = :'dev'), 2, 'whom Atlas refused');
select ok((select count(*) from public.audit_log where action = 'money.read' and outcome = 'allowed' and metadata ->> 'person' = :'owner_id') >= 5, 'and whom it answered');
select ok(exists (select 1 from public.audit_log where action = 'api_key.money_scope' and actor_kind = 'owner'), 'when the owner allowed it');
select is((select count(*)::int from public.audit_log where metadata::text ~ '48213|24106'), 0, 'never an amount');
select is((select count(*)::int from public.task_events where payload::text ~ '48213|24106'), 0, 'nor in the history of tasks');
select cmp_ok(pg_temp.reads(:'owner_id', 'select public.atlas_money_access(false)')::int, '>=', 1, 'the owner stops it');
select is(pg_temp.asks(:'atlas_key', :'owner_id', :'a') ->> 'reason', 'money_not_allowed', 'and Atlas knows nothing again');
select is(pg_temp.does(:'acc', format('delete from public.project_money_lines where project_id = %L', :'a')), 'ok', 'accounts deletes lines');
select is((select count(*)::int from public.project_money_lines where project_id = :'a'), 0, 'they are gone');

select * from finish();
rollback;
