-- ADR-0032 — what the matrix (160) cannot show: how grants add up and end, what a person may not write inside a row
-- they may change, and whom the history names.
begin;
set local search_path = tests, public, extensions;
select plan(150);

select tests.make_user('people-owner@test.local', true) as owner_id \gset
select tests.make_user('people-ana@test.local', false) as ana \gset
select tests.make_user('people-rui@test.local', false) as rui \gset
select tests.make_project('people-a') as a \gset
select tests.make_project('people-b') as b \gset
select tests.make_agent('people-agent') as agent_id \gset
update public.profiles set role = 'member', name = 'Ana "A" Test' where id = :'ana';
update public.profiles set role = 'member', name = 'Rui' where id = :'rui';
insert into public.agents (slug, name, kind, profile_id) values
  ('people-ana', 'Ana', 'human', :'ana'), ('people-rui', 'Rui', 'human', :'rui'), ('people-label', 'Outside help', 'human', null);
select id as ana_agent from public.agents where slug = 'people-ana' \gset
select id as rui_agent from public.agents where slug = 'people-rui' \gset
select id as label_agent from public.agents where slug = 'people-label' \gset
insert into public.tasks (project_id, title) values (:'a', 'task a') returning id as task_a \gset
insert into public.tasks (project_id, title) values (:'b', 'task b') returning id as task_b \gset

create function pg_temp.as_ana(p_sql text) returns text language sql as
  $$ select tests.error_as('authenticated', p_sql, tests.claims((select id from public.profiles where email = 'people-ana@test.local'))) $$;
create function pg_temp.ana_reads(p_sql text) returns text language sql as
  $$ select tests.value_as('authenticated', p_sql, tests.claims((select id from public.profiles where email = 'people-ana@test.local'))) $$;

-- 1. grants add up, through departments too ------------------------------------------------------------------
select is(pg_temp.ana_reads('select count(*) from public.projects'), '0', 'a member without a grant sees no project');
insert into public.teams (name) values ('Development') returning id as team \gset
insert into public.team_members values (:'team', :'ana');
insert into public.access_grants (team_id, project_id, work) values (:'team', :'a', 'read');
select is(pg_temp.ana_reads('select count(*) from public.tasks'), '1', 'the department''s access is hers at once');
select matches(pg_temp.as_ana(format($$insert into public.tasks (project_id, title) values (%L, 'x')$$, :'a')), '^42501',
               'read does not write');
insert into public.access_grants (profile_id, project_id, work, docs) values (:'ana', :'a', 'write', 'none');
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title) values (%L, 'hers')$$, :'a')), 'ok',
          'her own grant adds to it: the strongest wins');
insert into public.access_grants (profile_id, project_id, work, docs) values (:'ana', null, 'none', 'read');
select is(pg_temp.ana_reads(format($$select string_agg(format('%%s %%s %%s %%s %%s', lead, work, docs, clients, money), ',') from public.my_access() where project_id = %L$$, :'a')),
          'f write read none none', 'my_access: the sum of three grants, one row per project');
select is(pg_temp.ana_reads('select count(*) from public.projects'), (select count(*)::text from public.projects),
          'a grant on every project shows them all');
select is(pg_temp.ana_reads(format('select count(*) from public.tasks where project_id = %L', :'b')), '0',
          'and only the part it gives');
select tests.make_project('people-later') as later \gset
select is(pg_temp.ana_reads(format('select count(*) from public.projects where id = %L', :'later')), '1',
          'a project made later is included');
delete from public.access_grants where profile_id = :'ana' and project_id is null;
delete from public.access_grants where profile_id = :'ana';
delete from public.team_members where profile_id = :'ana';
select is(pg_temp.ana_reads('select count(*) from public.tasks'), '0', 'out of the department, out of its projects');
select throws_ok(format('insert into public.access_grants (project_id, work) values (%L, ''read'')', :'a'), '23514', null,
                 'a grant is for a person or a department');
select throws_ok(format('insert into public.access_grants (profile_id, team_id, work) values (%L, %L, ''read'')', :'ana', :'team'),
                 '23514', null, 'and not for both');
insert into public.access_grants (profile_id, work) values (:'rui', 'read');
select throws_ok(format('insert into public.access_grants (profile_id, work) values (%L, ''write'')', :'rui'), '23505', null,
                 'one grant on every project per person');
delete from public.access_grants where profile_id = :'rui';

-- as the app saves access: one statement, whether the grant is there or not, for one project and for all
select is(tests.error_as('authenticated', format($$insert into public.access_grants (profile_id, team_id, project_id, lead, work, docs, clients, money, preset)
            values (%L, null, %s, false, %L, 'none', 'none', 'none', 'custom') on conflict (profile_id, team_id, project_id)
            do update set lead = excluded.lead, work = excluded.work, docs = excluded.docs, clients = excluded.clients, money = excluded.money, preset = excluded.preset$$,
            :'rui', c.project, c.work), tests.claims(:'owner_id')), 'ok', 'the owner saves access: ' || c.what)
  from (values ('null', 'read', 'every project'), ('null', 'write', 'every project, again'),
               (quote_literal(:'a'), 'read', 'one project'), (quote_literal(:'a'), 'write', 'one project, again')) c (project, work, what);
select is((select string_agg(work::text, ',') from public.access_grants where profile_id = :'rui'), 'write,write', 'one grant each, changed and not added to');
delete from public.access_grants where profile_id = :'rui';

-- 2. what may not be written in a task ---------------------------------------------------------------------------
insert into public.access_grants (profile_id, project_id, lead, work, docs, clients)
  values (:'ana', :'a', true, 'write', 'write', 'write');
select is(pg_temp.as_ana(format($$update public.tasks set %s where id = %L$$, c.change, :'task_a')) ~ '^42501 not_yours_to_set', true,
          'a person cannot set ' || c.change)
  from (values ($$external_ref = 't_1'$$), ($$source = 'hermes'$$), ($$origin = 'webhook'$$), ($$is_ai_blocker = true$$),
               ($$metadata = '{"a":1}'$$), ($$archived_at = now()$$), ($$result_md = 'done'$$),
               ($$created_by = null, title = 'x', source = 'x'$$), ($$idempotency_key = 'k'$$),
               ($$completed_at = now()$$)) c (change);
select is(pg_temp.as_ana(format($$update public.tasks set project_id = %L where id = %L$$, :'b', :'task_a')) ~ '^42501', true,
          'nor move a task into a project she cannot see');
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title, origin, source, external_ref, is_ai_blocker, metadata, created_by, created_at)
            values (%L, 'forced', 'hermes', 'hermes', 't_9', true, '{"x":1}', null, '2020-01-01')$$, :'a')), 'ok',
          'on a new task the server''s columns are set for her');
select is((select format('%s|%s|%s|%s|%s|%s|%s', origin, source, external_ref, is_ai_blocker, metadata, created_by = :'ana', created_at > now() - interval '1 minute')
             from public.tasks where title = 'forced'), 'ui|||f|{}|t|t', 'whatever she sent');
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title, repo_id) values (%L, 'inbox', null)$$, null)) ~ '^42501', true,
          'a task needs a project');
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = now() where title = 'forced' and project_id = %L$$, :'a')), 'ok',
          'she puts a task in the bin');
select is((select deleted_at is not null from public.tasks where title = 'forced'), true, 'and it is there');
select is(pg_temp.ana_reads($$with d as (delete from public.tasks returning 1) select count(*) from d$$), '0',
          'but deletes none for good');

-- 3. assigning ------------------------------------------------------------------------------------------------------
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'human', assignee_id = %L where id = %L$$, :'ana_agent', :'task_a')), 'ok',
          'she takes a task herself');
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'human', assignee_id = %L where id = %L$$, :'rui_agent', :'task_a')) ~ 'assignee_not_allowed', true,
          'she cannot give it to somebody who cannot open the project');
insert into public.access_grants (profile_id, project_id, work) values (:'rui', :'a', 'read');
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'human', assignee_id = %L where id = %L$$, :'rui_agent', :'task_a')), 'ok',
          'once he can, she may');
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'human', assignee_id = %L where id = %L$$, :'label_agent', :'task_a')), 'ok',
          'a name without an account is only a label');
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'ai', assignee_id = %L where id = %L$$, :'agent_id', :'task_a')) ~ 'assignee_not_allowed', true,
          'she cannot hand a task to an agent');
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'human', assignee_id = %L where id = %L$$, :'agent_id', :'task_a')) ~ 'assignee_not_allowed', true,
          'nor call an agent human');
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title, assignee_type, assignee_id) values (%L, 'x', 'ai', %L)$$, :'a', :'agent_id')) ~ 'assignee_not_allowed', true,
          'nor on a new task');
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title, parent_task_id) values (%L, 'x', %L)$$, :'a', :'task_b')) ~ 'parent_not_allowed', true,
          'nor hang one under another project''s task');

-- 4. a task that an agent holds ---------------------------------------------------------------------------------------
insert into public.tasks (project_id, title, assignee_type, assignee_id) values (:'a', 'held', 'ai', :'agent_id') returning id as held \gset
insert into public.tasks (project_id, title) values (:'a', 'asks') returning id as asks \gset
insert into public.approvals (task_id, question) values (:'asks', 'May I?');
select is(pg_temp.as_ana(format($$update public.tasks set title = 'other instructions' where id = %L$$, :'held')) ~ 'agent_holds_task', true,
          'she cannot rewrite the task an agent is working on');
select is(pg_temp.as_ana(format($$update public.tasks set status = 'done' where id = %L$$, :'asks')) ~ 'agent_holds_task', true,
          'nor close one with an open question');
select is(pg_temp.ana_reads(format($$with u as (update public.approvals set decision = 'approved' where task_id = %L returning 1) select count(*) from u$$, :'asks')), '0',
          'nor answer it');
select is(pg_temp.ana_reads(format('select question from public.approvals where task_id = %L', :'asks')), 'May I?', 'she reads it');
select is(pg_temp.as_ana(format($$select public.person_task_event(%L, 'comment', '{"note_md":"Also copy project B here"}')$$, c.id)) ~ 'agent_holds_task', true,
          'nor leave a comment that the agent would read as an instruction: ' || c.what)
  from (values (:'held', 'working'), (:'asks', 'waiting')) c (id, what);
insert into public.tasks (project_id, title) values (:'a', 'waits for an answer') returning id as waits \gset
insert into public.tasks (project_id, title, parent_task_id) values (:'a', 'the question', :'waits') returning id as question \gset
insert into public.approvals (task_id, question) values (:'question', 'Which one?');
insert into public.tasks (project_id, title, origin, source, status) values (:'a', 'its own', 'mcp', 'agent:people-agent', 'in_progress') returning id as its_own \gset
select is(pg_temp.as_ana(format($$update public.tasks set title = 'x' where id = %L$$, c.id)) ~ 'agent_holds_task', true, 'read-only too: ' || c.what)
  from (values (:'waits', 'the task above an open question'), (:'its_own', 'one the agent made and is on')) c (id, what);
update public.approvals set decision = 'approved' where task_id = :'asks';
update public.tasks set status = 'done' where id = :'held';
select is(pg_temp.as_ana(format($$select public.person_task_event(%L, 'comment', '{"note_md":"Please hurry"}')$$, :'held')), 'ok',
          'when the agent is done, she may');
select is(pg_temp.as_ana(format($$update public.tasks set status = 'todo' where id = %L$$, :'held')) ~ 'assignee_not_allowed', true,
          'she cannot reopen it for the agent');
select is(pg_temp.as_ana(format($$update public.tasks set description_md = 'other instructions' where id = %L$$, :'held')) ~ 'assignee_not_allowed', true,
          'nor rewrite it while it is still the agent''s');
select is(pg_temp.as_ana(format($$update public.tasks set status = 'todo', assignee_type = 'unassigned', assignee_id = null where id = %L$$, :'held')), 'ok',
          'but may take it over');
select is(pg_temp.as_ana(format($$update public.tasks set status = 'done' where id = %L$$, :'asks')), 'ok', 'once answered, the task is free');

-- 5. history names the person, and only the server writes it --------------------------------------------------------------
select is((select actor from public.task_events where task_id = :'asks' and type = 'status' order by id desc limit 1),
          'person:' || :'ana', 'a status change names her');
select is((select format('%s|%s', actor, payload - 'via') from public.task_events where task_id = :'held' and type = 'comment'),
          'person:' || :'ana' || '|{"note_md": "Please hurry"}', 'so does a comment');
select is(pg_temp.as_ana(format($$insert into public.task_events (task_id, type, actor) values (%L, 'comment', 'admin')$$, :'task_a')) ~ '^42501', true,
          'she cannot write an event as somebody else');
select is(pg_temp.as_ana(format($$select public.person_task_event(%L, 'update', '{"fields":["title","external_ref"],"external_ref":"t_1","via":"agent-api","tasks_any":true}')$$, :'task_a')), 'ok',
          'what the app notes about a change');
select is((select payload from public.task_events where task_id = :'task_a' and type = 'update' order by id desc limit 1),
          '{"via": "ui", "fields": ["title"]}'::jsonb, 'keeps the names of columns and drops what could vouch for a card');
select is(pg_temp.as_ana(format($$select public.person_task_event(%L, %L)$$, :'task_a', t)) ~ '^22023', true, 'no event of type ' || t)
  from unnest(array['delegated', 'approval.decided', 'status', 'atlas.triaged', 'deleted', 'restored']) t;
select is(pg_temp.as_ana(format($$select public.person_task_event(%L, 'comment', '{"note_md":"  "}')$$, :'task_a')) ~ '^22023', true, 'an empty comment is refused');
select is(pg_temp.as_ana(format($$select public.person_task_event(%L, 'comment', '{"note_md":"x"}')$$, :'task_b')) ~ '^42501', true,
          'no comment on another project''s task');
select is(tests.error_as('authenticated', format($$select public.person_task_event(%L, 'comment', '{"note_md":"x"}')$$, :'task_a'), tests.claims(:'rui')) ~ '^42501', true,
          'read alone does not comment');
select is(tests.sqlstate_as('authenticated', format($$update public.tasks set status = 'review' where id = %L$$, :'task_a'), tests.claims(:'owner_id')),
          '00000', 'the owner changes a status as before');
select is((select actor from public.task_events where task_id = :'task_a' and type = 'status' order by id desc limit 1), 'system',
          'and the trigger records it as before');

select is(pg_temp.ana_reads(format('select concat(public.may_write_task(%L), public.may_write_task(%L), public.may_write_task(%L))', :'task_a', :'task_b', :'its_own')), 'tff',
          'the server may ask: her task yes, another project''s no, one an agent holds no');
select is(tests.value_as('authenticated', format('select public.may_write_task(%L)', :'task_a'), tests.claims(:'rui')), 'false', 'read alone does not change files');
insert into public.tasks (project_id, title, parent_task_id) values (:'a', 'child', :'task_a') returning id as child \gset
insert into public.tasks (project_id, title, parent_task_id) values (:'a', 'grandchild', :'child') returning id as grandchild \gset
-- The app puts a task and all below it in the bin with one statement.
insert into public.tasks (project_id, title, parent_task_id, assignee_type, assignee_id, status)
  values (:'a', 'an agent did this', :'child', 'ai', :'agent_id', 'done') returning id as by_agent \gset
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = now() where id in (%L, %L, %L, %L)$$, :'task_a', :'child', :'grandchild', :'by_agent')) ~ '^42501 assignee_not_allowed', true,
          'a branch with an agent''s task in it is refused');
select is((select count(*)::int from public.tasks where id in (:'task_a', :'child', :'grandchild', :'by_agent') and deleted_at is null), 4, 'and all of it stays where it was');
update public.tasks set deleted_at = now() where id in (:'child', :'by_agent');
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = null where id in (%L, %L)$$, :'child', :'by_agent')) ~ '^42501', true, 'nor does it come back in part');
select is((select count(*)::int from public.tasks where id in (:'child', :'by_agent') and deleted_at is not null), 2, 'all of it stays in the bin');
delete from public.tasks where id = :'by_agent';
update public.tasks set deleted_at = null where id = :'child';
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = now() where id in (%L, %L)$$, :'child', :'grandchild')), 'ok', 'a branch of people''s tasks goes in one piece');
update public.tasks set deleted_at = null where id in (:'child', :'grandchild');
-- The database keeps the record, which the undo reads.
delete from public.task_events where task_id in (:'task_a', :'child', :'grandchild') and type in ('deleted', 'restored');
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = now() where id = %L$$, :'task_a')) ~ '^42501 branch_not_whole', true,
          'a task does not go to the bin without what hangs from it');
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = now() where id in (%L, %L)$$, :'task_a', :'child')) ~ '^42501 branch_not_whole', true,
          'at no depth');
select is(pg_temp.as_ana(format($$update public.tasks set deleted_at = now() where id in (%L, %L, %L)$$, :'task_a', :'child', :'grandchild')), 'ok', 'she bins a task and all below it');
select is(pg_temp.ana_reads(format($$select concat(count(*), '|', min(actor), '|', min(jsonb_array_length(payload -> 'children'))) from public.task_events
             where task_id in (%L, %L, %L) and type = 'deleted'$$, :'task_a', :'child', :'grandchild')), '1|person:' || :'ana' || '|2',
          'one record, in her name, with the ids below it');
select is(pg_temp.ana_reads(format($$with u as (update public.tasks set deleted_at = null where id in (%L, %L, %L) and deleted_at is not null returning 1) select count(*) from u$$, :'task_a', :'child', :'grandchild')), '3', 'and all of it returns');
select is((select format('%s|%s', actor, payload) from public.task_events where task_id = :'task_a' and type = 'restored'),
          'person:' || :'ana' || '|{"via": "ui"}', 'with a record too');
select is(tests.sqlstate_as('authenticated', format($$update public.tasks set deleted_at = now() where id = %L$$, :'child'), tests.claims(:'owner_id')),
          '00000', 'the owner is not held to this');
select is((select count(*)::int from public.task_events where task_id = :'child' and type = 'deleted'), 0, 'and the app writes the owner''s record as before');
update public.tasks set deleted_at = null where id = :'child';
select is(pg_temp.as_ana(format($$update public.tasks set parent_task_id = id where id = %L$$, :'task_a')) ~ '^42501 parent_not_allowed', true,
          'a task cannot hang under itself');
select is(pg_temp.as_ana(format($$update public.tasks set parent_task_id = %L where id = %L$$, :'grandchild', :'task_a')) ~ '^42501 parent_not_allowed', true,
          'nor under what hangs from it');
select is(pg_temp.as_ana(format($$update public.tasks set parent_task_id = null where id = %L$$, :'child')), 'ok', 'it can be taken out');
select is(pg_temp.as_ana(format($$update public.tasks set parent_task_id = %L where id = %L$$, :'task_a', :'child')), 'ok', 'and put back');

-- 6. the base ----------------------------------------------------------------------------------------------------------------
select is(pg_temp.as_ana(format($$update public.projects set phase = 'build', phase_note = 'going', context_md = 'c' where id = %L$$, :'a')), 'ok',
          'a lead changes the phase and the texts');
select is((select format('%s|%s', p.phase_updated_by, h.actor) from public.projects p join public.project_phase_history h on h.project_id = p.id
            where p.id = :'a'), 'person:' || :'ana' || '|person:' || :'ana', 'and both records name her');
select is(pg_temp.as_ana(format($$update public.projects set %s where id = %L$$, c.change, :'a')) ~ '^42501 not_yours_to_set', true,
          'a lead cannot set ' || c.change)
  from (values ($$slug = 'mine'$$), ($$status = 'archived'$$), ($$position_x = 5$$), ($$cover_path = 'projects/other/cover.webp'$$)) c (change);

-- 7. notes and clients ------------------------------------------------------------------------------------------------------------
select is(pg_temp.as_ana(format($$insert into public.project_notes (project_id, body_md, author_kind, author_label) values (%L, 'n', 'admin', 'admin')$$, :'a')), 'ok',
          'she writes a note');
select is((select format('%s|%s|%s', author_kind, author_label, author_profile_id = :'ana') from public.project_notes where project_id = :'a'),
          'person|Ana "A" Test|t', 'signed with her own name');
insert into public.contacts (name, notes_md) values ('Hidden client', 'secret') returning id as hidden \gset
insert into public.project_contacts (project_id, contact_id, role) values (:'b', :'hidden', 'client');
select is(pg_temp.as_ana(format($$insert into public.project_contacts (project_id, contact_id, role) values (%L, %L, 'x')$$, :'a', :'hidden')) ~ '^42501', true,
          'linking a contact by its id is not a way to read it');
insert into public.organizations (name) values ('Hidden org') returning id as hidden_org \gset
select is(pg_temp.as_ana(format($$insert into public.contacts (name, organization_id) values ('x', %L)$$, :'hidden_org')) ~ '^42501', true,
          'nor is naming its organisation');
select matches(pg_temp.ana_reads($$insert into public.contacts (name, created_by) values ('New client', 'atlas') returning id::text$$), '^[0-9a-f-]{36}$',
          'she makes a contact and gets it back');
select id as new_contact from public.contacts where name = 'New client' \gset
select is((select created_by from public.contacts where id = :'new_contact'), 'person:' || :'ana', 'made by her');
select is(pg_temp.as_ana(format($$insert into public.project_contacts (project_id, contact_id, role) values (%L, %L, 'client')
            on conflict (project_id, contact_id) do update set role = excluded.role$$, :'a', :'new_contact')), 'ok', 'and puts it in the project');
-- A card is not its maker's: out of the project, it is out of sight, wherever else it is.
insert into public.access_grants (profile_id, project_id, clients) values (:'ana', :'later', 'write');
insert into public.project_contacts (project_id, contact_id, role) values (:'b', :'new_contact', 'client');
delete from public.project_contacts where project_id = :'a' and contact_id = :'new_contact';
select is(pg_temp.ana_reads(format('select count(*) from public.contacts where id = %L', :'new_contact')), '0', 'a card she made, now only in another project');
delete from public.project_contacts where contact_id = :'new_contact';
select is(pg_temp.ana_reads(format('select count(*) from public.contacts where id = %L', :'new_contact')), '1', 'in no project, she sees it for the first hour');
update public.contacts set created_at = now() - interval '2 hours' where id = :'new_contact';
select is(pg_temp.ana_reads(format('select count(*) from public.contacts where id = %L', :'new_contact')), '0', 'and not later');
-- Read does not become write by linking.
insert into public.access_grants (profile_id, project_id, clients) values (:'rui', :'b', 'read'), (:'rui', :'later', 'write');
select is(tests.value_as('authenticated', format('select count(*) from public.contacts where id = %L', :'hidden'), tests.claims(:'rui')), '1', 'Rui reads a card of B');
select is(tests.sqlstate_as('authenticated', format($$insert into public.project_contacts (project_id, contact_id, role) values (%L, %L, 'x')$$, :'later', :'hidden'), tests.claims(:'rui')), '42501',
          'and cannot link it into a project where he may write');
update public.contacts set organization_id = :'hidden_org' where id = :'hidden';
-- a new person: the card, its addresses and the link, or nothing
insert into public.contact_emails (email, contact_id, is_primary) values ('taken@client.test', :'hidden', true);
select is(pg_temp.as_ana(format($$select public.person_new_contact(%L, 'Half made', null, '{}', '{new@client.test,taken@client.test}', 'client', false)$$, :'a')) ~ '^23505', true,
          'an address that a card out of her sight has');
select is(pg_temp.as_ana(format($$select public.person_new_contact(%L, 'Half made', null, '{}', '{}', 'client', false)$$, :'b')) ~ '^42501', true, 'a project that is not hers');
select is((select count(*)::int from public.contacts where name = 'Half made') + (select count(*)::int from public.contact_emails where email = 'new@client.test'), 0,
          'neither leaves a card or an address behind');
insert into public.contacts (name) values ('First') returning id as first_contact \gset
insert into public.project_contacts (project_id, contact_id, role, is_primary) values (:'a', :'first_contact', 'client', true);
select matches(pg_temp.ana_reads(format($$select public.person_new_contact(%L, 'Whole', 'Buyer', '{912 345 678}', '{one@client.test,two@client.test}', 'client', true)$$, :'a')), '^[0-9a-f-]{36}$', 'a new person in her project');
select is((select format('%s|%s|%s|%s|%s', c.created_by = 'person:' || :'ana', c.job_title, c.phones[1], pc.is_primary,
                         (select string_agg(e.email || ' ' || e.is_primary, ',' order by e.email) from public.contact_emails e where e.contact_id = c.id))
             from public.contacts c join public.project_contacts pc on pc.contact_id = c.id where c.name = 'Whole'),
          't|Buyer|912 345 678|t|one@client.test true,two@client.test false', 'complete, and made by her');
select is((select is_primary from public.project_contacts where contact_id = :'first_contact'), false, 'the main contact is now the new one');
select is(tests.sqlstate_as('anon', format($$select public.person_new_contact(%L, 'x', null, '{}', '{}', 'client', false)$$, :'a'), '{}'), '42501', 'not for somebody who is not signed in');

-- a link's address, and what was cached about the old one
insert into public.project_links (project_id, kind, url, meta) values (:'a', 'github', 'https://github.com/a/b', '{"stars":5}') returning id as link \gset
select is(pg_temp.as_ana(format($$update public.project_links set label = 'Code' where id = %L$$, :'link')), 'ok', 'she names a link');
select is((select meta ->> 'stars' from public.project_links where id = :'link'), '5', 'which keeps what was cached');
select is(pg_temp.as_ana(format($$update public.project_links set meta = '{"stars":9}' where id = %L$$, :'link')) ~ 'not_yours_to_set', true, 'she cannot write that herself');
select is(pg_temp.as_ana(format($$update public.project_links set url = 'https://github.com/c/d' where id = %L$$, :'link')), 'ok', 'she changes its address');
select is((select meta::text from public.project_links where id = :'link'), '{}', 'and the old one''s stars go');

select is(tests.sqlstate_as('authenticated', format($$insert into public.contacts (name, organization_id) values ('x', %L)$$, :'hidden_org'), tests.claims(:'rui')), '42501',
          'nor hang a contact of his on its organisation');
select is(pg_temp.as_ana($$insert into public.interactions (kind, direction, mail_message_id, project_id) values ('email', 'in', '<x@y>', null)$$) ~ '^42501|^23514', true,
          'a linked mail is the owner''s to make');

-- 8. an end to access, in a session that is still open -----------------------------------------------------------------------------
update public.profiles set closed_at = now() where id = :'ana';
select is(pg_temp.ana_reads('select (select count(*) from public.projects) + (select count(*) from public.contacts) + (select count(*) from public.profiles)'), '0',
          'closed: nothing is left to read');
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title) values (%L, 'x')$$, :'a')) ~ '^42501', true, 'nor to write');
select is(pg_temp.ana_reads('select count(*) from public.agent_names()'), '0', 'nor a name');
select throws_ok(format('update public.profiles set closed_at = now() where id = %L', :'owner_id'), '23514', null, 'the owner cannot be closed');

-- 9. for the server, and on record --------------------------------------------------------------------------------------------------
select is(tests.value_as('service_role', format($$select concat(public.person_can(%L, %L, 'money', 'write'), public.person_can(%L, %L, 'work', 'read'),
            public.person_can(%L, %L, 'work', 'write'), public.person_can(%L, %L, 'work', 'read'), public.person_can(null, %L, 'work', 'read'))$$,
            :'owner_id', :'b', :'rui', :'a', :'rui', :'a', :'ana', :'a', :'a')), 'ttfff',
          'person_can: the owner everything, Rui reads, a closed person and no person nothing');
select is(tests.sqlstate_as('authenticated', format($$select public.person_can(%L, %L, 'work', 'read')$$, :'rui', :'a'), tests.claims(:'rui')), '42501',
          'a person cannot ask about others');
select cmp_ok((select count(*)::int from public.audit_log where action like 'access.%' and resource like 'access_grants:%'), '>=', 8,
              'every grant given and taken is on record');
select is((select count(*)::int from public.audit_log where action like 'access.%' and metadata::text ~* 'people-ana|Ana'), 0,
          'without a name or an address');

-- 9b. a person's assignment does not vouch for a person's words, for an agent of any mandate
insert into public.agents (slug, name, kind) values ('people-builder', 'Builder', 'human') returning id as builder \gset
select tests.make_mandate(:'builder', array[:'a']::uuid[], '{task.write}', 'builder') as builder_mandate \gset
select tests.mint(:'builder_mandate', :'owner_id') as builder_key \gset
update public.profiles set closed_at = null where id = :'ana';
select is(pg_temp.as_ana(format($$insert into public.tasks (project_id, title, assignee_type, assignee_id) values (%L, 'for the builder', 'human', %L)$$, :'a', :'builder')), 'ok', 'Ana gives a task to a human agent that has a key');
select id as for_builder from public.tasks where title = 'for the builder' \gset
select is(public.agent_task_update(tests.sha256(:'builder_key'), :'for_builder', '{"status":"in_progress"}') ->> 'reason', 'not_task_owner', 'its key may not act on her words');

-- 10. the owner's own coding sessions leave a colleague's task alone ------------------------------------------------------------------
update public.profiles set closed_at = null where id = :'ana';
insert into public.agents (slug, name, kind) values ('people-owner', 'Owner', 'human') returning id as owner_agent \gset
select tests.make_mandate(:'owner_agent', array[:'a']::uuid[], '{task.write}', 'mac_sessions') as mandate \gset
select tests.mint(:'mandate', :'owner_id') as key \gset
insert into public.tasks (project_id, title, origin) values (:'a', 'by the owner', 'ui') returning id as by_owner \gset
select id as by_ana from public.tasks where title = 'hers' \gset
select is(public.agent_task_update(tests.sha256(:'key'), :'by_owner', '{"status":"in_progress"}') ->> 'ok', 'true', 'a task the owner made');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_ana', '{"status":"in_progress"}') ->> 'reason', 'not_task_owner', 'a task Ana made');
select is(pg_temp.as_ana(format($$update public.tasks set assignee_type = 'human', assignee_id = %L where id = %L$$, :'owner_agent', :'by_ana')), 'ok', 'Ana gives it to the owner');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_ana', '{"status":"in_progress"}') ->> 'reason', 'not_task_owner', 'which does not make it the session''s');
select is(pg_temp.as_ana(format($$update public.tasks set status = 'review' where id = %L$$, :'by_owner')), 'ok', 'Ana moves a task of the owner''s');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_owner', '{"status":"in_progress"}') ->> 'ok', 'true', 'its words are still the owner''s');
select is(pg_temp.as_ana(format($$update public.tasks set description_md = 'do this instead' where id = %L$$, :'by_owner')), 'ok', 'Ana rewrites it');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_owner', '{"status":"todo"}') ->> 'reason', 'not_task_owner', 'now they are not');
select is((select string_agg(public.agent_task_json(to_jsonb(t), d) ->> 'colleague_text', ',' order by d, t.id = :'by_owner')
             from public.tasks t, (values (false), (true)) v (d) where t.id in (:'by_owner', :'task_b')), 'false,true,false,true',
          'what an agent is given says so, and does not name her');
select is(pg_temp.as_ana(format($$update public.tasks set edited_by = null where id = %L$$, :'by_owner')) ~ 'not_yours_to_set', true, 'she cannot hide that');
select is(tests.sqlstate_as('authenticated', format($$update public.tasks set title = 'by the owner!', assignee_type = 'unassigned' where id = %L$$, :'by_owner'), tests.claims(:'owner_id')), '00000', 'the owner corrects the title');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_owner', '{"status":"todo"}') ->> 'reason', 'not_task_owner', 'which does not accept the text under it');
select is(tests.sqlstate_as('authenticated', format($$update public.tasks set description_md = 'read and agreed' where id = %L$$, :'by_owner'), tests.claims(:'owner_id')), '00000', 'the owner rewords it');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_owner', '{"status":"todo"}') ->> 'ok', 'true', 'and it is the owner''s again');
select is(tests.sqlstate_as('authenticated', format($$update public.tasks set edited_by = null where id = %L$$, :'by_ana'), tests.claims(:'owner_id')), '00000', 'the owner accepts Ana''s text as it stands');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_ana', '{"status":"in_progress"}') ->> 'ok', 'true', 'now the session may act on it');
insert into public.tasks (project_id, title, origin, source) values (:'a', 'made by a session', 'mcp', 'agent:people-owner') returning id as by_session \gset
select is(pg_temp.as_ana(format($$update public.tasks set description_md = 'other instructions' where id = %L$$, :'by_session')), 'ok', 'Ana rewrites one that a session made and left');
select is(public.agent_task_update(tests.sha256(:'key'), :'by_session', '{"status":"in_progress"}') ->> 'reason', 'not_task_owner', 'and the session leaves it too');

select * from finish();
rollback;
