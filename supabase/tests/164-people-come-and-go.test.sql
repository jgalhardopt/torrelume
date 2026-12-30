-- ADR-0032 D9, D10 — somebody joins and somebody leaves.
begin;
set local search_path = tests, public, extensions;
select plan(35);

select tests.make_user('come-owner@test.local', true) as owner_id \gset
select tests.make_user('come-ana@test.local', false) as ana \gset
select tests.make_user('come-rui@test.local', false) as rui \gset
select tests.make_project('come-a') as a \gset
select tests.make_project('come-b') as b \gset
create function pg_temp.owner_does(p_sql text) returns text language sql as
  $$ select tests.error_as('authenticated', p_sql, tests.claims((select id from public.profiles where email = 'come-owner@test.local'))) $$;
create function pg_temp.reads(p_user uuid, p_sql text) returns text language sql as
  $$ select tests.value_as('authenticated', p_sql, tests.claims(p_user)) $$;

-- 1. in ---------------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', format('select public.person_admit(%L, ''Ana'')', :'ana'), tests.claims(:'ana')), '42501', 'nobody lets themselves in');
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''  '')', :'ana')) ~ '^22023', true, 'a person has a name');
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''x'')', gen_random_uuid())) ~ '^P0002', true, 'and an account');
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''x'')', :'owner_id')) ~ '^22023', true, 'the owner stays the owner');
select is(pg_temp.owner_does(format('select public.person_admit(%L, '' Ána Conceição '')', :'ana')), 'ok', 'the owner lets Ana in');
select is((select format('%s|%s', role, name) from public.profiles where id = :'ana'), 'member|Ána Conceição', 'a member, by name');
select is((select format('%s|%s|%s|%s', slug, name, kind, active) from public.agents where profile_id = :'ana'), 'ana-conceicao|Ána Conceição|human|t', 'whom tasks can be assigned to');
select is(pg_temp.reads(:'ana', 'select count(*) from public.projects'), '0', 'and who sees nothing until access is given');
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''Ana Conceicao'')', :'rui')), 'ok', 'a second person with the same name');
select is((select slug from public.agents where profile_id = :'rui') ~ '^ana-conceicao-[0-9a-f]{8}$', true, 'gets a short name of their own');
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''Rui'')', :'rui')), 'ok', 'letting in twice is a change of name');
select is((select count(*)::int from public.agents where profile_id = :'rui'), 1, 'and makes no second agent');
select id as ana_agent from public.agents where profile_id = :'ana' \gset
select id as rui_agent from public.agents where profile_id = :'rui' \gset

select tests.make_user('come-namesake@test.local', false) as namesake \gset
-- Written small and without its accent on purpose: the public copy of this file names the owner differently, and the
-- name has to become the reserved short name there too.
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''owner'')', :'namesake')), 'ok', 'somebody with the owner''s first name');
select is((select slug from public.agents where profile_id = :'namesake') ~ '^owner-[0-9a-f]{8}$', true, 'is not taken for the owner');

-- 2. out ----------------------------------------------------------------------------------------------------------
insert into public.teams (name) values ('Come and go') returning id as team \gset
insert into public.team_members values (:'team', :'ana');
insert into public.access_grants (team_id, project_id, work) values (:'team', :'a', 'write');
insert into public.access_grants (profile_id, project_id, work, docs) values (:'ana', :'b', 'write', 'write'), (:'rui', :'a', 'write', 'none');
insert into public.tasks (project_id, title, assignee_type, assignee_id, status) values
  (:'a', 'open in a', 'human', :'ana_agent', 'in_progress'), (:'b', 'open in b', 'human', :'ana_agent', 'todo'), (:'a', 'done in a', 'human', :'ana_agent', 'done');
insert into public.project_notes (project_id, body_md, author_kind, author_label, author_profile_id) values (:'b', 'by Ana', 'person', 'Ana', :'ana');
select is(pg_temp.reads(:'ana', 'select count(*) from public.tasks'), '3', 'Ana works');
select is(tests.sqlstate_as('authenticated', format('select public.person_close(%L)', :'rui'), tests.claims(:'ana')), '42501', 'she cannot send others away');
select is(pg_temp.owner_does(format('select public.person_close(%L)', :'owner_id')) ~ '^P0002', true, 'nobody ends the owner''s access');
select is(pg_temp.owner_does(format('select public.person_close(%L, %L)', :'ana', :'ana_agent')) ~ '^22023', true, 'her tasks cannot go to herself');
select is((select closed_at from public.profiles where id = :'ana'), null, 'a refusal changes nothing');
select is(pg_temp.reads(:'owner_id', format('select public.person_close(%L, %L)', :'ana', :'rui_agent')), '2', 'the owner ends it: two open tasks');
select is((select assignee_id from public.tasks where title = 'open in a'), :'rui_agent'::uuid, 'one goes to Rui, who can open that project');
select is((select format('%s|%s', assignee_type, assignee_id) from public.tasks where title = 'open in b'), 'unassigned|', 'the other to nobody, because he cannot open that one');
select is((select assignee_id from public.tasks where title = 'done in a'), :'ana_agent'::uuid, 'what she finished stays hers');
select is(pg_temp.reads(:'ana', 'select (select count(*) from public.projects) + (select count(*) from public.tasks) + (select count(*) from public.profiles)'), '0', 'her open session reads nothing');
select is((select count(*)::int from public.access_grants where profile_id = :'ana') + (select count(*)::int from public.team_members where profile_id = :'ana'), 0, 'grants and departments are gone');
select is((select active from public.agents where id = :'ana_agent'), false, 'she can be assigned nothing');
select is((select author_label from public.project_notes where body_md = 'by Ana'), 'Ana', 'her words keep her name');
select ok(exists (select 1 from public.audit_log where action = 'access.update' and resource = 'profiles:' || :'ana' and metadata #>> '{to,closed_at}' is not null), 'it is on record');
select is(pg_temp.owner_does(format('select public.person_close(%L)', :'ana')), 'ok', 'a second time is harmless');

-- 3. back --------------------------------------------------------------------------------------------------------------
select is(pg_temp.owner_does(format('select public.person_admit(%L, ''Ana C.'')', :'ana')), 'ok', 'she comes back');
select is((select format('%s|%s', p.closed_at is null, a.active) from public.profiles p join public.agents a on a.profile_id = p.id where p.id = :'ana'), 't|t', 'open again');
select is(pg_temp.reads(:'ana', 'select count(*) from public.projects'), '0', 'without the access she had');
select is(tests.sqlstate_as('service_role', format('select public.person_admit(%L, ''x'')', :'ana')), '42501', 'the server cannot do this on its own');
select is(tests.sqlstate_as('service_role', format('select public.person_close(%L)', :'ana')), '42501', 'neither one');
select is(tests.sqlstate_as('anon', format('select public.person_close(%L)', :'ana')), '42501', 'nor a stranger');

select * from finish();
rollback;
