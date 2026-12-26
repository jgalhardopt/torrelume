-- 106 — mail_accounts.from_name: the admin writes it, the shape check holds.
begin;
set local search_path = tests, public, extensions;
select plan(5);

select tests.make_user('fn-admin@test.local', true) as admin_id \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('FN', 'fn@example.com', 'imap.example.com', 'smtp.example.com', 'fn@example.com')
returning id as acc \gset

select ok(has_column_privilege('authenticated', 'public.mail_accounts', 'from_name', 'UPDATE'),
          'authenticated may write from_name (column grant)');
select is(tests.value_as('authenticated',
  format($$with u as (update public.mail_accounts set from_name = 'Alex Work' where id = %L returning 1)
           select count(*) from u$$, :'acc'),
  tests.claims(:'admin_id')), '1', 'admin sets a sender name');
select is(tests.sqlstate_as('service_role',
  format($$update public.mail_accounts set from_name = E'Alex\r\nBcc: x@mail.example' where id = %L$$, :'acc')),
  '23514', 'a line break is refused (no header injection)');
select is(tests.sqlstate_as('service_role',
  format($$update public.mail_accounts set from_name = 'Eu <outro@x.example>' where id = %L$$, :'acc')),
  '23514', 'angle brackets are refused');
select is(tests.sqlstate_as('service_role',
  format($$update public.mail_accounts set from_name = '  ' where id = %L$$, :'acc')),
  '23514', 'blank is refused (null means no name)');

select * from finish();
rollback;
