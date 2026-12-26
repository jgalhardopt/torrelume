-- 110 (ADR-0027 A2, ADR-0028 A6) — agenda participants and the rule action "Link to project":
-- calendar_event_contacts is admin only (anon nothing, non-admin sees nothing), one row
-- per event and person, cascades from both sides; a rule may have the link as its only action, a
-- rule with no action is still refused unless disabled; deleting a project or a tag that is a rule's
-- only action succeeds and leaves the rule disabled (the 108 bug, ADR-0028 A6); an email linked
-- twice to the same project is refused (the action treats 23505 as "already linked").
begin;
set local search_path = tests, public, extensions;
select plan(25);

select tests.make_user('links-admin@test.local', true) as admin_id \gset
select tests.make_user('links-viewer@test.local', false) as viewer_id \gset
select tests.make_project('test-links') as proj \gset
select tests.make_project('test-links-2') as proj2 \gset
select tests.make_project('test-links-3') as proj3 \gset

insert into public.contacts (name) values ('Tom Links') returning id as tom \gset
insert into public.contacts (name) values ('Eva Links') returning id as eva \gset
insert into public.calendar_events (uid, title, starts_at, ends_at, project_id, created_by)
values ('links-1@app.example.test', 'Reunião', '2026-12-10 10:00+00', '2026-12-10 11:00+00', :'proj', 'owner')
returning id as ev \gset
insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
values ('links-2@app.example.test', 'Visita', '2026-12-11 10:00+00', '2026-12-11 11:00+00', 'owner')
returning id as ev2 \gset
insert into public.calendar_event_contacts (event_id, contact_id) values (:'ev', :'tom'), (:'ev', :'eva'), (:'ev2', :'tom');

-- 1. calendar_event_contacts: access -------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.calendar_event_contacts'::regclass),
          'calendar_event_contacts: RLS on');
select ok(not has_table_privilege('anon', 'public.calendar_event_contacts', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
          'anon holds nothing');
select ok(not has_table_privilege('service_role', 'public.calendar_event_contacts', 'TRUNCATE'),
          'service_role privileges narrowed from the default ALL');
select is((select count(*)::int from pg_policies
            where schemaname = 'public' and tablename = 'calendar_event_contacts'
              and policyname = 'admin_all' and cmd = 'ALL' and roles = '{authenticated}'),
          1, 'one admin_all policy for authenticated');
select is(tests.value_as('authenticated',
            format('select count(*) from public.calendar_event_contacts where event_id = %L', :'ev'),
            tests.claims(:'viewer_id')),
          '0', 'non-admin sees no participant');
select is(tests.sqlstate_as('authenticated',
            format('insert into public.calendar_event_contacts (event_id, contact_id) values (%L, %L)', :'ev2', :'eva'),
            tests.claims(:'viewer_id')),
          '42501', 'non-admin cannot add a participant');
select is(tests.value_as('authenticated',
            format('select count(*) from public.calendar_event_contacts where event_id = %L', :'ev'),
            tests.claims(:'admin_id')),
          '2', 'admin reads the participants');
select is(tests.sqlstate_as('authenticated',
            format('insert into public.calendar_event_contacts (event_id, contact_id) values (%L, %L)', :'ev2', :'eva'),
            tests.claims(:'admin_id')),
          '00000', 'admin adds a participant');
select is(tests.sqlstate_as('service_role',
            format('insert into public.calendar_event_contacts (event_id, contact_id) values (%L, %L)', :'ev', :'tom')),
          '23505', 'a person is a participant of an event once');

-- 2. cascades ----------------------------------------------------------------------------------------------
delete from public.contacts where id = :'eva';
select is((select count(*)::int from public.calendar_event_contacts where contact_id = :'eva'), 0,
          'deleting a contact removes them from every event');
delete from public.calendar_events where id = :'ev2';
select is((select count(*)::int from public.calendar_event_contacts where event_id = :'ev2'), 0,
          'deleting an event removes its participants');
select is((select count(*)::int from public.contacts where id = :'tom'), 1,
          'the person stays when an event goes');

-- 3. mail_rules: "Link to project" --------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role',
            format($$insert into public.mail_rules (name, from_contains, link_project_id) values ('Harbor', '@stay.example', %L)$$, :'proj')),
          '00000', 'a rule whose only action is the project link is valid');
select is(tests.sqlstate_as('service_role',
            $$insert into public.mail_rules (name, from_contains) values ('Nada', '@stay.example')$$),
          '23514', 'a rule with no action is still refused');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.mail_rules (name, from_contains, link_project_id) values ('X', 'a', %L)$$, gen_random_uuid())),
          '23503', 'the link names an existing project');

insert into public.mail_rules (name, from_contains, mark_read, link_project_id)
values ('Lida e ligada', '@b.example', true, :'proj2') returning id as both \gset
delete from public.projects where id = :'proj2';
select is((select link_project_id::text from public.mail_rules where id = :'both'), null,
          'deleting the project clears the link of a rule that has another action');

insert into public.mail_rules (name, from_contains, link_project_id)
values ('Só ligada', '@c.example', :'proj3') returning id as linkonly \gset
select is(tests.sqlstate_as('service_role', format('delete from public.projects where id = %L', :'proj3')),
          '00000', 'deleting the project of a link-only rule succeeds (ADR-0028 A6 fix)');
select is((select enabled::text || ' ' || coalesce(link_project_id::text, 'null')
             from public.mail_rules where id = :'linkonly'),
          'false null', 'the link-only rule survives, disabled, without its link');
select is((select enabled::text from public.mail_rules where id = :'both'), 'true',
          'a rule with another action stays enabled');

-- The 108 bug: a tag-only rule made deleting its tag fail.
insert into public.mail_tags (name) values ('Links-114') returning id as tag \gset
insert into public.mail_rules (name, from_contains, tag_id) values ('Só etiqueta', '@d.example', :'tag')
returning id as tagonly \gset
select is(tests.sqlstate_as('authenticated', format('delete from public.mail_tags where id = %L', :'tag'),
                            tests.claims(:'admin_id')),
          '00000', 'the admin deletes a tag that is a rule''s only action');
select is((select enabled::text || ' ' || coalesce(tag_id::text, 'null')
             from public.mail_rules where id = :'tagonly'),
          'false null', 'the tag-only rule survives, disabled, without its tag');
select is(tests.sqlstate_as('service_role', format('update public.mail_rules set enabled = true where id = %L', :'tagonly')),
          '23514', 'a rule without an action cannot be switched on again');
select is(tests.sqlstate_as('service_role',
            $$insert into public.mail_rules (name, from_contains, enabled) values ('Parada', '@e.example', false)$$),
          '00000', 'a disabled rule may have no action');

-- 4. the email interaction a link writes -----------------------------------------------------------------
insert into public.interactions (kind, direction, project_id, mail_message_id, mail_mailbox, mail_uid, mail_from,
                                 subject, source, created_by)
values ('email', 'in', :'proj', '<links-1@stay.example>', 'INBOX', 7, 'tom@stay.example', 'Orçamento', 'mail', 'owner');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.interactions (kind, direction, project_id, mail_message_id, source, created_by)
                     values ('email', 'in', %L, '<links-1@stay.example>', 'mail', 'mail-rules')$$, :'proj')),
          '23505', 'the same email is linked to a project once');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.interactions (kind, direction, calendar_event_id, project_id, duration_min, source, created_by)
                     values ('meeting', null, %L, %L, 60, 'text', 'owner')$$, :'ev', :'proj')),
          '00000', '"How did it go?" logs a meeting on the event');

select * from finish();
rollback;
