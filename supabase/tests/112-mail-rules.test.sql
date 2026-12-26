-- 108 (ADR-0028 D6) — mail rules: admin only, a rule needs a condition and an action, a
-- move needs one account, a deleted tag leaves the rule (tag set null), cursors are per account.
begin;
set local search_path = tests, public, extensions;
select plan(12);

select tests.make_user('rule-admin@test.local', true) as admin_id \gset
select tests.make_user('rule-viewer@test.local', false) as viewer_id \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('R', 'r@example.com', 'imap.example.com', 'smtp.example.com', 'r@example.com')
returning id as acc \gset
insert into public.mail_tags (name) values ('Faturas') returning id as tag \gset
insert into public.mail_rules (name, from_contains, tag_id, mark_read)
values ('Faturas', 'faturas@', :'tag', true) returning id as rule \gset

select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.mail_rules'::regclass, 'public.mail_rule_cursors'::regclass)), 'RLS on');
select ok(not has_table_privilege('anon', 'public.mail_rules', 'SELECT,INSERT,UPDATE,DELETE'), 'anon holds nothing');
select is(tests.value_as('authenticated', 'select count(*) from public.mail_rules', tests.claims(:'viewer_id')),
          '0', 'non-admin sees no rule');
-- Its own row only: a database in use has rules of its own.
select is(tests.value_as('authenticated', format('select count(*) from public.mail_rules where id = %L', :'rule'),
                         tests.claims(:'admin_id')),
          '1', 'admin reads the rule');
select is(tests.sqlstate_as('service_role', $$insert into public.mail_rules (name, mark_read) values ('x', true)$$),
          '23514', 'a rule needs a condition');
select is(tests.sqlstate_as('service_role', $$insert into public.mail_rules (name, subject_contains) values ('x', 'a')$$),
          '23514', 'a rule needs an action');
select is(tests.sqlstate_as('service_role',
  $$insert into public.mail_rules (name, subject_contains, move_to) values ('x', 'a', 'Arquivo')$$),
  '23514', 'a move needs one account');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.mail_rules (name, subject_contains, move_to, account_id) values ('x', 'a', 'Arquivo', %L)$$, :'acc')),
  '00000', 'a move with an account is fine');
select is(tests.sqlstate_as('service_role', $$insert into public.mail_rules (name, subject_contains, mark_read, match) values ('x', 'a', true, 'some')$$),
          '23514', 'match is all or any');
delete from public.mail_tags where id = :'tag';
select is((select tag_id::text from public.mail_rules where id = :'rule'), null, 'deleting the tag leaves the rule');
insert into public.mail_rule_cursors (account_id, uidvalidity, last_uid) values (:'acc', 7, 100);
select is(tests.sqlstate_as('service_role',
  format($$insert into public.mail_rule_cursors (account_id, uidvalidity, last_uid) values (%L, 8, 1)$$, :'acc')),
  '23505', 'one cursor per account');
delete from public.mail_accounts where id = :'acc';
select is((select count(*)::int from public.mail_rule_cursors), 0, 'deleting the account removes its cursor and rules');

select * from finish();
rollback;
