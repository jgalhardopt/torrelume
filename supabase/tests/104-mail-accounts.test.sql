-- 090 — mail_accounts (ADR-0024): admin-only rows, the password only in Vault, set and read only by
-- service_role through the two definer functions, a pointer at another secret is never followed, and
-- deleting the account deletes its secret.
begin;
set local search_path = tests, public, extensions;
select plan(36);

select tests.make_user('mail-admin@test.local', true) as admin_id \gset
select tests.make_user('mail-viewer@test.local', false) as viewer_id \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Work', 'owner@example.test', 'imap.example.test', 'smtp.example.test', 'owner@example.test')
returning id as acc \gset

-- 1. shape and grants ------------------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.mail_accounts'::regclass), 'RLS is on');
select ok(not has_any_column_privilege('anon', 'public.mail_accounts', 'SELECT,INSERT,UPDATE,REFERENCES'),
          'anon holds no privilege on mail_accounts');
select ok(not has_table_privilege('authenticated', 'public.mail_accounts', 'TRUNCATE')
          and not has_table_privilege('authenticated', 'public.mail_accounts', 'TRIGGER')
          and not has_table_privilege('authenticated', 'public.mail_accounts', 'REFERENCES'),
          'authenticated keeps none of the default TRUNCATE/TRIGGER/REFERENCES grants');
select ok(not has_column_privilege('authenticated', 'public.mail_accounts', 'password_secret_id', 'UPDATE')
          and not has_column_privilege('authenticated', 'public.mail_accounts', 'password_secret_id', 'INSERT'),
          'authenticated cannot write password_secret_id');
select is((select count(*)::int from pg_proc
            where oid in ('public.mail_account_set_password(uuid,text)'::regprocedure,
                          'public.mail_account_password(uuid)'::regprocedure,
                          'public.mail_accounts_drop_secret()'::regprocedure)
              and prosecdef and proconfig @> array['search_path=""']), 3,
          'the three functions are security definer with an empty search_path');
select ok(not has_function_privilege('service_role', 'public.mail_accounts_reset_password()', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.mail_accounts_reset_password()', 'EXECUTE')
          and (select prosecdef and proconfig @> array['search_path=""'] from pg_proc
                where oid = 'public.mail_accounts_reset_password()'::regprocedure),
          'the reset trigger function is definer, empty search_path, executable by no API role');
select is((select string_agg(r || ':' || f, ',' order by r, f)
             from unnest(array['anon', 'authenticated', 'service_role']) as r,
                  unnest(array['public.mail_account_set_password(uuid,text)', 'public.mail_account_password(uuid)',
                               'public.mail_accounts_drop_secret()']) as f
            where has_function_privilege(r, f, 'EXECUTE')),
          'service_role:public.mail_account_password(uuid),service_role:public.mail_account_set_password(uuid,text)',
          'only service_role executes the two password functions; nobody executes the trigger function');

select is(tests.sqlstate_as('authenticated',
            format($$update public.mail_accounts set imap_port = 22 where id = %L$$, :'acc'),
            tests.claims(:'admin_id')), '23514', 'an IMAP port outside 993/143 is refused');
select is(tests.sqlstate_as('authenticated',
            format($$update public.mail_accounts set smtp_port = 6379 where id = %L$$, :'acc'),
            tests.claims(:'admin_id')), '23514', 'an SMTP port outside 465/587/25 is refused');

-- 2. RLS -------------------------------------------------------------------------------------------------
select is(tests.value_as('authenticated', 'select count(*) from public.mail_accounts', tests.claims(:'viewer_id')),
          '0', 'a non-admin user sees no account');
select is(tests.sqlstate_as('anon', 'select count(*) from public.mail_accounts'), '42501', 'anon cannot read');
select is(tests.value_as('authenticated', format('select count(*) from public.mail_accounts where id = %L', :'acc'),
                        tests.claims(:'admin_id')),
          '1', 'the admin reads the account');
select is(tests.sqlstate_as('authenticated', format($$update public.mail_accounts set label = 'Novo' where id = %L$$, :'acc'),
                            tests.claims(:'admin_id')), '00000', 'the admin renames it');
select is(tests.sqlstate_as('authenticated',
            format($$update public.mail_accounts set password_secret_id = gen_random_uuid() where id = %L$$, :'acc'),
            tests.claims(:'admin_id')), '42501', 'the admin cannot point it at a secret');
select is(tests.sqlstate_as('authenticated',
            $$insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
              values ('x', 'x@example.test', 'imap.example.test', 'smtp.example.test', 'x')$$,
            tests.claims(:'viewer_id')), '42501', 'a non-admin user cannot add an account');

-- 3. nobody but service_role touches the password --------------------------------------------------------
select is(tests.sqlstate_as('anon', format($$select public.mail_account_password(%L)$$, :'acc')), '42501',
          'anon cannot read a password');
select is(tests.sqlstate_as('authenticated', format($$select public.mail_account_password(%L)$$, :'acc'),
                            tests.claims(:'admin_id')), '42501', 'not even the admin session reads a password');
select is(tests.sqlstate_as('authenticated', format($$select public.mail_account_set_password(%L, 'x')$$, :'acc'),
                            tests.claims(:'viewer_id')), '42501', 'a non-admin user cannot set a password');
select is(tests.sqlstate_as('anon', 'select count(*) from vault.decrypted_secrets'), '42501',
          'anon cannot read Vault directly');

-- 4. service_role round trip -----------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role', format($$select public.mail_account_set_password(%L, 'app-pass 1')$$, :'acc')),
          '00000', 'service_role sets the password');
select is(tests.value_as('service_role', format($$select public.mail_account_password(%L)$$, :'acc')),
          'app-pass 1', 'and reads it back');
select is((select count(*)::int from public.mail_accounts a join vault.secrets s
             on s.id = a.password_secret_id and s.name = 'mail_account:' || a.id::text where a.id = :'acc'), 1,
          'the row points at its own Vault secret; the table holds no password');
select tests.value_as('service_role', format($$select public.mail_account_set_password(%L, 'app-pass 2')$$, :'acc'));
select is(tests.value_as('service_role', format($$select public.mail_account_password(%L)$$, :'acc')),
          'app-pass 2', 'a second set updates the same secret');
select is(tests.sqlstate_as('service_role', format($$select public.mail_account_set_password(%L, '')$$, :'acc')),
          '22023', 'an empty password is refused');

-- 5. a pointer at someone else's secret is never followed ------------------------------------------------
select vault.create_secret('atlas-webhook-value', 'test_other_secret') as other \gset
update public.mail_accounts set password_secret_id = :'other' where id = :'acc';
select is(tests.value_as('service_role', format($$select coalesce(public.mail_account_password(%L), 'null')$$, :'acc')),
          'null', 'a row pointing at another secret reads no password');
select tests.value_as('service_role', format($$select public.mail_account_set_password(%L, 'app-pass 3')$$, :'acc'));
select is((select decrypted_secret from vault.decrypted_secrets where id = :'other'), 'atlas-webhook-value',
          'setting the password does not overwrite the other secret');

-- 6. pointing the account at another server forgets the password ----------------------------------------
select tests.value_as('service_role', format($$select public.mail_account_set_password(%L, 'app-pass 4')$$, :'acc'));
select password_secret_id as before_secret from public.mail_accounts where id = :'acc' \gset
select is(tests.sqlstate_as('authenticated',
            format($$update public.mail_accounts set label = 'Só o nome', sort_order = 3 where id = %L$$, :'acc'),
            tests.claims(:'admin_id')), '00000', 'the admin renames the account');
select is(tests.value_as('service_role', format($$select public.mail_account_password(%L)$$, :'acc')),
          'app-pass 4', 'a rename keeps the password');
select is(tests.sqlstate_as('authenticated',
            format($$update public.mail_accounts set imap_host = 'imap.attacker.test' where id = %L$$, :'acc'),
            tests.claims(:'admin_id')), '00000', 'the admin points the account at another IMAP host');
select is((select password_secret_id from public.mail_accounts where id = :'acc'), null::uuid,
          'the pointer is cleared');
select is(tests.value_as('service_role', format($$select coalesce(public.mail_account_password(%L), 'null')$$, :'acc')),
          'null', 'no password is read for the new host');
select is((select count(*)::int from vault.secrets where id = :'before_secret'), 0,
          'and the old Vault secret is gone');
select tests.value_as('service_role', format($$select public.mail_account_set_password(%L, 'app-pass 5')$$, :'acc'));
update public.mail_accounts set smtp_port = 587, smtp_tls = false where id = :'acc';
select is((select password_secret_id from public.mail_accounts where id = :'acc'), null::uuid,
          'an SMTP port or TLS change clears it too');

-- 7. delete removes the account's own secret only --------------------------------------------------------
select tests.value_as('service_role', format($$select public.mail_account_set_password(%L, 'app-pass 6')$$, :'acc'));
select ok(exists (select 1 from vault.secrets where name = 'mail_account:' || :'acc'), 'fixture: a secret before the delete');
select tests.value_as('authenticated', format($$delete from public.mail_accounts where id = %L returning 1$$, :'acc'),
                      tests.claims(:'admin_id'));
select is((select count(*)::int from vault.secrets where name = 'mail_account:' || :'acc'), 0,
          'deleting the account deletes its Vault secret');
select is((select count(*)::int from vault.secrets where id = :'other'), 1, 'and leaves every other secret alone');

select * from finish();
rollback;
