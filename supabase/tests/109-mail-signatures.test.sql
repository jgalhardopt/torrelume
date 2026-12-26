-- 105 (ADR-0028 D2) — mail_accounts.signature_html: the admin writes it, anon cannot, the
-- length cap holds, and changing it keeps the stored password (the reset trigger ignores it).
begin;
set local search_path = tests, public, extensions;
select plan(6);

select tests.make_user('sig-admin@test.local', true) as admin_id \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Sig', 'sig@example.com', 'imap.example.com', 'smtp.example.com', 'sig@example.com')
returning id as acc \gset
select public.mail_account_set_password(:'acc', 'segredo');

select ok(has_column_privilege('authenticated', 'public.mail_accounts', 'signature_html', 'UPDATE')
          and has_column_privilege('authenticated', 'public.mail_accounts', 'signature_html', 'INSERT'),
          'authenticated may write signature_html (column grant)');
select ok(not has_column_privilege('anon', 'public.mail_accounts', 'signature_html', 'SELECT,UPDATE'),
          'anon may not read or write it');
select ok(not has_column_privilege('authenticated', 'public.mail_accounts', 'password_secret_id', 'UPDATE'),
          'the password pointer is still not writable by the session');
select is(tests.value_as('authenticated',
  format($$with u as (update public.mail_accounts set signature_html = '<p>Alex</p>' where id = %L returning 1)
           select count(*) from u$$, :'acc'),
  tests.claims(:'admin_id')), '1', 'admin sets a signature');
select isnt((select password_secret_id from public.mail_accounts where id = :'acc'), null,
            'a signature change keeps the stored password');
select is(tests.sqlstate_as('service_role',
  format($$update public.mail_accounts set signature_html = repeat('x', 20001) where id = %L$$, :'acc')),
  '23514', 'longer than 20 000 characters refused');

select * from finish();
rollback;
