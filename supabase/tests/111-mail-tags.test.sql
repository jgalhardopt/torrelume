-- 107 (ADR-0028 D5) — mail tags: admin only, unique names ignoring case, Message-ID shape,
-- one tag per message once, and the cascades (account, tag).
begin;
set local search_path = tests, public, extensions;
select plan(14);

select tests.make_user('tag-admin@test.local', true) as admin_id \gset
select tests.make_user('tag-viewer@test.local', false) as viewer_id \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('T', 't@example.com', 'imap.example.com', 'smtp.example.com', 't@example.com')
returning id as acc \gset
insert into public.mail_tags (name) values ('Cliente') returning id as tag \gset
insert into public.mail_message_tags (account_id, message_id, tag_id, mailbox, uid, from_addr, subject)
values (:'acc', '<m1@x.example>', :'tag', 'INBOX', 42, 'tom@stay.example', 'Orçamento');

select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.mail_tags'::regclass, 'public.mail_message_tags'::regclass)),
          'RLS on for both tables');
select ok(not has_table_privilege('anon', 'public.mail_message_tags', 'SELECT,INSERT,UPDATE,DELETE'),
          'anon holds nothing');
select is((select count(*)::int from pg_policies where schemaname = 'public'
            and tablename in ('mail_tags', 'mail_message_tags') and policyname = 'admin_all'
            and qual ~* 'select\s+(public\.)?is_admin\(\)'), 2, 'admin_all InitPlan on both');
select is(tests.sqlstate_as('anon', 'select 1 from public.mail_tags'), '42501', 'anon: read refused');
select is(tests.value_as('authenticated',
  'select (select count(*) from public.mail_tags) + (select count(*) from public.mail_message_tags)',
  tests.claims(:'viewer_id')), '0', 'non-admin sees nothing');
select is(tests.value_as('authenticated', 'select count(*) from public.mail_message_tags',
  tests.claims(:'admin_id')), '1', 'admin reads the tagged message');
select is(tests.sqlstate_as('authenticated', $$insert into public.mail_tags (name) values ('Faturas')$$,
  tests.claims(:'admin_id')), '00000', 'admin creates a tag');
select is(tests.sqlstate_as('service_role', $$insert into public.mail_tags (name) values (' cliente ')$$),
  '23505', 'tag names unique ignoring case and outer spaces');
select is(tests.sqlstate_as('service_role', $$insert into public.mail_tags (name) values ('')$$),
  '23514', 'blank name refused');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.mail_message_tags (account_id, message_id, tag_id, mailbox, uid)
           values (%L, 'm1@x.example', %L, 'INBOX', 1)$$, :'acc', :'tag')), '23514', 'Message-ID keeps its brackets');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.mail_message_tags (account_id, message_id, tag_id, mailbox, uid)
           values (%L, '<m1@x.example>', %L, 'Archive', 7)$$, :'acc', :'tag')), '23505', 'a tag once per message');
delete from public.mail_tags where id = :'tag';
select is((select count(*)::int from public.mail_message_tags), 0, 'deleting a tag removes its links');
insert into public.mail_tags (name) values ('Outra') returning id as tag2 \gset
insert into public.mail_message_tags (account_id, message_id, tag_id, mailbox, uid)
values (:'acc', '<m2@x.example>', :'tag2', 'INBOX', 9);
delete from public.mail_accounts where id = :'acc';
select is((select count(*)::int from public.mail_message_tags), 0, 'deleting an account removes its tagged messages');
select is((select count(*)::int from public.mail_tags where id = :'tag2'), 1, '… but not the tag');

select * from finish();
rollback;
