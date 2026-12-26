-- 109 (ADR-0028 D4) — mail outbox: admin only, anon nothing, the claim takes a row once,
-- the stored copy is kept while a message can still go, the bucket is private and has no policy.
begin;
set local search_path = tests, public, extensions;
select plan(15);

select tests.make_user('outbox-admin@test.local', true) as admin_id \gset
select tests.make_user('outbox-viewer@test.local', false) as viewer_id \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('O', 'o@example.com', 'imap.example.com', 'smtp.example.com', 'o@example.com')
returning id as acc \gset
insert into public.mail_outbox (id, account_id, send_at, to_addrs, envelope_to, subject, message_id,
                                storage_path, size_bytes)
values (gen_random_uuid(), :'acc', now() - interval '1 minute', '{a@example.com}',
        '{a@example.com,b@example.com}', 'Olá', '<x@example.com>', 'acc/x.eml', 100)
returning id as due \gset
insert into public.mail_outbox (id, account_id, send_at, envelope_to, message_id, storage_path, size_bytes)
values (gen_random_uuid(), :'acc', now() + interval '1 day', '{a@example.com}', '<y@example.com>', 'acc/y.eml', 100)
returning id as later \gset

select ok((select relrowsecurity from pg_class where oid = 'public.mail_outbox'::regclass), 'RLS on');
select ok(not has_table_privilege('anon', 'public.mail_outbox', 'SELECT,INSERT,UPDATE,DELETE'), 'anon holds nothing');
select is(tests.value_as('authenticated', 'select count(*) from public.mail_outbox', tests.claims(:'viewer_id')),
          '0', 'non-admin sees nothing');
select is(tests.value_as('authenticated', format('select count(*) from public.mail_outbox where account_id = %L', :'acc'),
                        tests.claims(:'admin_id')),
          '2', 'admin lists the outbox');

-- The claim the cron route sends (one row at a time, by id and status): the first takes it, a
-- second identical one (another run, "Send now", "Cancel") finds nothing.
select is(tests.value_as('service_role', format(
  $$with c as (update public.mail_outbox set status = 'sending', claimed_at = now()
               where id = %L and status = 'queued' and send_at <= now() returning id)
    select count(*) from c$$, :'due')), '1', 'the first claim takes the due row');
select is(tests.value_as('service_role', format(
  $$with c as (update public.mail_outbox set status = 'sending', claimed_at = now()
               where id = %L and status = 'queued' and send_at <= now() returning id)
    select count(*) from c$$, :'due')), '0', 'a second claim takes nothing');
select is(tests.value_as('service_role', format(
  $$with c as (update public.mail_outbox set status = 'sending', claimed_at = now()
               where id = %L and status = 'queued' and send_at <= now() returning id)
    select count(*) from c$$, :'later')), '0', 'a row not yet due is not claimed');

select is(tests.sqlstate_as('service_role', format(
  $$update public.mail_outbox set status = 'failed', storage_path = null where id = %L$$, :'due')),
  '23514', 'a failed message keeps its stored copy');
select is(tests.sqlstate_as('service_role', format(
  $$update public.mail_outbox set status = 'sent' where id = %L$$, :'due')),
  '23514', 'sent needs sent_at');
select is(tests.sqlstate_as('service_role', format(
  $$update public.mail_outbox set status = 'sent', sent_at = now(), storage_path = null where id = %L$$, :'due')),
  '00000', 'sent, its copy gone');
select is(tests.sqlstate_as('service_role', format(
  $$update public.mail_outbox set status = 'cancelled', storage_path = null where id = %L$$, :'later')),
  '00000', 'cancelled, its copy gone');
select is(tests.sqlstate_as('service_role',
  format($$insert into public.mail_outbox (id, account_id, send_at, envelope_to, message_id, storage_path, size_bytes)
           values (gen_random_uuid(), %L, now(), '{}', '<z@example.com>', 'p', 1)$$, :'acc')),
  '23514', 'a message needs a recipient');

select ok((select not public from storage.buckets where id = 'mail-outbox'), 'bucket mail-outbox is private');
select is((select count(*)::int from pg_policies
            where schemaname = 'storage' and tablename = 'objects' and qual like '%mail-outbox%'),
          0, 'no storage policy opens the bucket');

delete from public.mail_accounts where id = :'acc';
select is((select count(*)::int from public.mail_outbox where account_id = :'acc'), 0,
          'deleting the account removes its rows');

select * from finish();
rollback;
