-- 103 (ADR-0027) — contacts and conversations: admin only on all seven tables (anon and
-- non-admin read and write nothing, the service role works), one answer per email address and
-- domain, webmail domains refused, kind-specific checks on interactions (direction, outcome,
-- duration, mail reference), an email linked to a project once, and the delete rules (set null for
-- context, cascade for links).
begin;
set local search_path = tests, public, extensions;
select plan(50);

select tests.make_user('crm-admin@test.local', true) as admin_id \gset
select tests.make_user('crm-viewer@test.local', false) as viewer_id \gset
select tests.make_project('test-crm') as proj \gset
select tests.make_project('test-crm-2') as proj2 \gset

insert into public.organizations (name, tax_id) values ('Harbor Rooms', '509999990')
returning id as org \gset
insert into public.organization_domains (domain, organization_id) values ('stay.example', :'org');
insert into public.contacts (name, organization_id, phones) values ('Tom Harbor', :'org', '{"+351 900 000 000"}')
returning id as tom \gset
insert into public.contact_emails (email, contact_id, is_primary) values ('tom@stay.example', :'tom', true);
insert into public.project_contacts (project_id, contact_id, role, is_primary) values (:'proj', :'tom', 'cliente', true);
insert into public.interactions (kind, direction, duration_min, outcome, project_id, summary_md, created_by)
values ('call', 'out', 12, 'connected', :'proj', 'Fica de mandar o orçamento.', 'owner')
returning id as call1 \gset
insert into public.interaction_contacts (interaction_id, contact_id) values (:'call1', :'tom');

-- 1. RLS, grants, policy shape on every table -------------------------------------------------------------
select ok(bool_and(c.relrowsecurity), 'RLS on for all seven tables')
  from pg_class c
 where c.oid in ('public.organizations'::regclass, 'public.organization_domains'::regclass,
                 'public.contacts'::regclass, 'public.contact_emails'::regclass,
                 'public.project_contacts'::regclass, 'public.interactions'::regclass,
                 'public.interaction_contacts'::regclass);
select ok(not bool_or(has_table_privilege('anon', t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')),
          'anon holds no privilege on any of them')
  from unnest(array['public.organizations', 'public.organization_domains', 'public.contacts',
                    'public.contact_emails', 'public.project_contacts', 'public.interactions',
                    'public.interaction_contacts']) t;
select ok(not bool_or(has_table_privilege('service_role', t, 'TRUNCATE')),
          'service_role cannot truncate them (narrowed from the default ALL)')
  from unnest(array['public.organizations', 'public.organization_domains', 'public.contacts',
                    'public.contact_emails', 'public.project_contacts', 'public.interactions',
                    'public.interaction_contacts']) t;
select is((select count(*)::int from pg_policies
            where schemaname = 'public'
              and tablename in ('organizations', 'organization_domains', 'contacts', 'contact_emails',
                                'project_contacts', 'interactions', 'interaction_contacts')
              and policyname = 'admin_all' and qual ~* 'select\s+(public\.)?is_admin\(\)'
              and with_check ~* 'select\s+(public\.)?is_admin\(\)'),
          7, 'each table has admin_all with is_admin() as an InitPlan in using and with check (088 shape)');
select is((select count(*)::int from pg_policies
            where schemaname = 'public' and policyname not like 'member%'
              and tablename in ('organizations', 'organization_domains', 'contacts', 'contact_emails',
                                'project_contacts', 'interactions', 'interaction_contacts')),
          7, 'and no other policy of the owner (the member_* ones: 160)');

-- 2. anon ------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', 'select 1 from public.contacts limit 1'), '42501', 'anon: contacts read refused');
select is(tests.sqlstate_as('anon', 'select 1 from public.interactions limit 1'), '42501', 'anon: interactions read refused');
select is(tests.sqlstate_as('anon', $$insert into public.contacts (name) values ('x')$$), '42501',
          'anon: contact insert refused');

-- 3. authenticated, not admin ----------------------------------------------------------------------------
select is(tests.value_as('authenticated',
  $$select (select count(*) from public.organizations) + (select count(*) from public.organization_domains)
         + (select count(*) from public.contacts) + (select count(*) from public.contact_emails)
         + (select count(*) from public.project_contacts) + (select count(*) from public.interactions)
         + (select count(*) from public.interaction_contacts)$$,
  tests.claims(:'viewer_id')), '0', 'non-admin sees no row in any of the seven tables');
select is(tests.sqlstate_as('authenticated', $$insert into public.contacts (name) values ('intruso')$$,
  tests.claims(:'viewer_id')), '42501', 'non-admin cannot insert a contact');
select is(tests.sqlstate_as('authenticated',
  $$insert into public.interactions (kind, direction, created_by) values ('call', 'in', 'owner')$$,
  tests.claims(:'viewer_id')), '42501', 'non-admin cannot insert an interaction');
select is(tests.value_as('authenticated',
  format($$with u as (update public.contacts set name = 'hijack' where id = %L returning 1) select count(*) from u$$, :'tom'),
  tests.claims(:'viewer_id')), '0', 'non-admin updates nothing');
select is(tests.value_as('authenticated',
  format($$with d as (delete from public.interactions where id = %L returning 1) select count(*) from d$$, :'call1'),
  tests.claims(:'viewer_id')), '0', 'non-admin deletes nothing');

-- 4. admin and the service role --------------------------------------------------------------------------
-- Its own call only: a database in use has calls of its own.
select is(tests.value_as('authenticated',
  format($$select count(*) from public.interactions i join public.interaction_contacts ic on ic.interaction_id = i.id
           where i.id = %L$$, :'call1'),
  tests.claims(:'admin_id')), '1', 'admin reads the call and who took part');
select is(tests.sqlstate_as('authenticated',
  $$insert into public.contacts (name, job_title) values ('Eva Contabilista', 'TOC')$$,
  tests.claims(:'admin_id')), '00000', 'admin inserts a contact');
select is(tests.value_as('authenticated',
  format($$with u as (update public.interactions set ai_summary_md = 'Assunto: orçamento' where id = %L returning 1)
           select count(*) from u$$, :'call1'),
  tests.claims(:'admin_id')), '1', 'admin updates an interaction');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.interactions (kind, direction, project_id, source, created_by, ai_summary_md)
           values ('call', 'in', %L, 'atlas', 'atlas', 'Ligou a confirmar a visita.')$$, :'proj')),
  '00000', 'service_role inserts (Atlas''s path)');
select is(tests.value_as('service_role', $$select count(*) from public.contact_emails where email = 'tom@stay.example'$$),
          '1', 'service_role reads (the sender lookup)');

-- 5. organisations, domains, emails ----------------------------------------------------------------------
select is(tests.sqlstate_as('service_role', $$insert into public.organizations (name) values ('  harbor rooms ')$$),
          '23505', 'organisation names are unique whatever the case and outer spaces');
select is(tests.sqlstate_as('service_role', $$insert into public.organizations (name) values ('   ')$$),
          '23514', 'blank organisation name refused');
select is(tests.sqlstate_as('service_role', $$insert into public.organizations (name, tax_id) values ('X Lda', '509 999 990')$$),
          '23514', 'tax_id with spaces refused (stored compact)');
select is(tests.sqlstate_as('service_role', $$insert into public.organizations (name, kind) values ('Y Lda', 'lead')$$),
          '23514', 'unknown organisation kind refused');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.organization_domains (domain, organization_id) values ('gmail.com', %L)$$, :'org')),
  '23514', 'webmail domain refused (identifies nobody)');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.organization_domains (domain, organization_id) values ('Stay.Example', %L)$$, :'org')),
  '23514', 'upper-case domain refused (stored lowercased)');
select is(tests.sqlstate_as('service_role',
  $$insert into public.organizations (name) values ('Outra') returning 1$$), '00000', 'a second organisation');
select is(tests.sqlstate_as('service_role',
  $$insert into public.organization_domains (domain, organization_id)
    select 'stay.example', id from public.organizations where name = 'Outra'$$),
  '23505', 'a domain belongs to one organisation');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.contact_emails (email, contact_id) values ('Tom@stay.example', %L)$$, :'tom')),
  '23514', 'upper-case email refused (stored lowercased)');
select is(tests.sqlstate_as('service_role',
  $$insert into public.contact_emails (email, contact_id)
    select 'tom@stay.example', id from public.contacts where name = 'Eva Contabilista'$$),
  '23505', 'an email address belongs to one person');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.contact_emails (email, contact_id, is_primary) values ('tom.2@stay.example', %L, true)$$, :'tom')),
  '23505', 'one primary email per contact');
select is(tests.sqlstate_as('service_role',
  $$insert into public.contacts (name, phones) values ('Tel errado', '{"900-000-000"}')$$),
  '23514', 'phone with dashes refused (digits, spaces, leading +)');

-- 6. project_contacts ------------------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role',
  format($$insert into public.project_contacts (project_id, contact_id, is_primary)
           select %L, id, true from public.contacts where name = 'Eva Contabilista'$$, :'proj')),
  '23505', 'one principal contact per project');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.project_contacts (project_id, contact_id, role) values (%L, %L, ' ')$$, :'proj2', :'tom')),
  '23514', 'blank role refused');

-- 7. interactions: kind-specific checks ------------------------------------------------------------------
select is(tests.sqlstate_as('service_role', $$insert into public.interactions (kind, created_by) values ('call', 'owner')$$),
          '23514', 'a call needs a direction');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, created_by) values ('meeting', 'in', 'owner')$$),
  '23514', 'a meeting has no direction');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, outcome, created_by) values ('meeting', 'connected', 'owner')$$),
  '23514', 'an outcome is for calls only');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, outcome, created_by) values ('call', 'out', 'ghosted', 'owner')$$),
  '23514', 'unknown call outcome refused');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, duration_min, created_by, mail_message_id)
    values ('email', 'in', 5, 'owner', '<a@b>')$$),
  '23514', 'an email has no duration');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, duration_min, created_by) values ('call', 'out', 1441, 'owner')$$),
  '23514', 'duration capped at one day');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, created_by) values ('email', 'in', 'owner')$$),
  '23514', 'an email needs its Message-ID');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, created_by, mail_message_id) values ('call', 'in', 'owner', '<a@b>')$$),
  '23514', 'a mail reference only on an email');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, created_by, mail_message_id) values ('email', 'in', 'owner', 'a@b')$$),
  '23514', 'Message-ID keeps its angle brackets');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, created_by, next_step_due) values ('call', 'out', 'owner', current_date)$$),
  '23514', 'a due date needs a next step');
select is(tests.sqlstate_as('service_role',
  $$insert into public.interactions (kind, direction, created_by) values ('call', 'out', 'Atlas!')$$),
  '23514', 'created_by is a slug');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.interactions (kind, direction, project_id, created_by, mail_message_id, mail_from, source)
           values ('email', 'in', %L, 'owner', '<orc-1@stay.example>', 'tom@stay.example', 'mail')$$, :'proj')),
  '00000', 'an email linked to a project (headers only)');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.interactions (kind, direction, project_id, created_by, mail_message_id)
           values ('email', 'in', %L, 'owner', '<orc-1@stay.example>')$$, :'proj')),
  '23505', 'the same email is linked to a project once');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.interactions (kind, direction, project_id, created_by, mail_message_id)
           values ('email', 'in', %L, 'owner', '<orc-1@stay.example>')$$, :'proj2')),
  '00000', 'and may be linked to another project too');

-- 8. delete rules ----------------------------------------------------------------------------------------
delete from public.organizations where id = :'org';
select is((select organization_id::text from public.contacts where id = :'tom'), null,
          'deleting an organisation keeps its people (organization_id set null)');
select is((select count(*)::int from public.organization_domains where domain = 'stay.example'), 0,
          '… and removes its domains');
delete from public.projects where id = :'proj';
select is((select project_id::text from public.interactions where id = :'call1'), null,
          'deleting a project keeps its conversations on the person''s timeline (project_id set null)');
delete from public.contacts where id = :'tom';
select is((select count(*)::int from public.contact_emails where contact_id = :'tom')
        + (select count(*)::int from public.interaction_contacts where contact_id = :'tom')
        + (select count(*)::int from public.project_contacts where contact_id = :'tom'), 0,
          'deleting a contact removes their emails and links');

select * from finish();
rollback;
