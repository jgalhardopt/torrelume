-- 116 — mail_digest (ADR-0026 D3 + A4): a scheduled digest run opens a headers window for itself only,
-- on Atlas's live mail key and accounts the owner allowed; each read is recorded against that window
-- with no key; the run closes it; a slot runs once; Atlas's own key can never use a run window; the
-- stored digest refuses body-like keys; "Stop everything" stops the digest.
begin;
set local search_path = tests, public, extensions;
select plan(49);

select tests.make_user('md-admin@test.local', true) as admin_id \gset
select tests.make_user('md-viewer@test.local', false) as viewer_id \gset

insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Digest allowed', 'da@example.test', 'imap.example.test', 'smtp.example.test', 'da@example.test')
returning id as acc1 \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Digest not allowed', 'dn@example.test', 'imap.example.test', 'smtp.example.test', 'dn@example.test')
returning id as acc2 \gset

-- Calls as the cron route (service_role) and as the owner, returning the jsonb answer.
create function pg_temp.svc(p_sql text) returns jsonb language sql as $$
  select tests.value_as('service_role', p_sql)::jsonb;
$$;
create function pg_temp.admin(p_sql text, p_user uuid) returns jsonb language sql as $$
  select tests.value_as('authenticated', p_sql, tests.claims(p_user))::jsonb;
$$;
create function pg_temp.begin_run(p_slot timestamptz, p_accs uuid[]) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.mail_digest_begin(%L::timestamptz, %L::uuid[])::text', p_slot, p_accs));
$$;
create function pg_temp.use_run(p_run uuid, p_acc uuid, p_uids bigint[]) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.mail_digest_use(%L::uuid, %L::uuid, %L, %L::bigint[])::text',
                            p_run, p_acc, 'INBOX', p_uids));
$$;
create function pg_temp.finish_run(p_run uuid, p_status text, p_digest jsonb) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.mail_digest_finish(%L::uuid, %L, null, %L::jsonb)::text',
                            p_run, p_status, p_digest));
$$;
create function pg_temp.atlas_use(p_action text) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_use(%L, %L::uuid, %L, 1, %L, %L::bigint[])::text',
    tests.sha256('gsk_mdatlas'), (select id from public.mail_accounts where email = 'da@example.test'),
    p_action, 'INBOX', '{1}'))::jsonb;
$$;
-- A slot a little in the past, unique per call (minute offsets), so the slot rule is never in the way.
create function pg_temp.slot(p_min int) returns timestamptz language sql as $$
  select date_trunc('minute', now()) - make_interval(mins => p_min);
$$;

-- 1. shape, RLS, privileges ---------------------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.mail_digests'::regclass), 'RLS on mail_digests');
select is((select string_agg(r || ':' || p, ',')
             from unnest(array['anon', 'authenticated', 'service_role']) r,
                  unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
            where has_table_privilege(r, 'public.mail_digests', p)), null,
          'no API role writes mail_digests directly');
select ok(not has_table_privilege('anon', 'public.mail_digests', 'SELECT'), 'anon cannot read mail_digests');
select is((select string_agg(r || ':' || f, ',' order by r, f)
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.mail_digest_begin(timestamptz,uuid[])',
                               'public.mail_digest_use(uuid,uuid,text,bigint[])',
                               'public.mail_digest_finish(uuid,text,text,jsonb)',
                               'public.mail_grant_use(text,uuid,text,integer,text,bigint[])']) f
            where has_function_privilege(r, f, 'EXECUTE')),
          'service_role:public.mail_digest_begin(timestamptz,uuid[]),'
          'service_role:public.mail_digest_finish(uuid,text,text,jsonb),'
          'service_role:public.mail_digest_use(uuid,uuid,text,bigint[]),'
          'service_role:public.mail_grant_use(text,uuid,text,integer,text,bigint[])',
          'the digest functions and mail_grant_use: service_role only');
select is((select count(*)::int from pg_proc
            where proname in ('mail_digest_begin', 'mail_digest_use', 'mail_digest_finish', 'mail_grant_use')
              and pronamespace = 'public'::regnamespace and prosecdef and proconfig @> array['search_path=""']),
          4, 'all four are security definer with an empty search_path');
select is(tests.sqlstate_as('authenticated', format($$select public.mail_digest_begin(now(), array[%L]::uuid[])$$, :'acc1'),
                            tests.claims(:'admin_id')), '42501', 'not even the owner''s session starts a run directly');

-- 2. no mail key yet, accounts not allowed ---------------------------------------------------------------------------
select pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc1'), :'admin_id');
select is(pg_temp.begin_run(pg_temp.slot(1), array[:'acc1']::uuid[]) ->> 'reason', 'no_mail_key',
          'no Atlas mail key: no run');
select is((select status || '/' || reason from public.mail_digests where slot_at = pg_temp.slot(1)),
          'refused/no_mail_key', 'the refused run is recorded, so the slot is not retried');

insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('atlas-md', tests.sha256('gsk_mdatlas'), 'gsk_mdat', '{agent:read,agent:act,mail:read}', :'atlas_agent')
returning id as atlas_key \gset

select is(pg_temp.begin_run(pg_temp.slot(1), array[:'acc1']::uuid[]) ->> 'reason', 'already_run',
          'a slot runs once, even after a refusal');
select is(pg_temp.begin_run(pg_temp.slot(2), array[:'acc1', :'acc2']::uuid[]) ->> 'reason', 'account_not_allowed',
          'an account the owner has not allowed for Atlas stops the run (tampered settings reach nothing)');
select is(pg_temp.begin_run(pg_temp.slot(3), '{}'::uuid[]) ->> 'reason', 'invalid_accounts', 'no account: no run');
select is(pg_temp.begin_run(now() + interval '1 hour', array[:'acc1']::uuid[]) ->> 'reason', 'invalid_slot',
          'a slot in the future is refused');
select is(pg_temp.begin_run(now() - interval '2 days', array[:'acc1']::uuid[]) ->> 'reason', 'invalid_slot',
          'a slot two days old is refused');
select is((select count(*)::int from public.audit_log where action = 'mail.digest_run' and outcome = 'refused'
             and reason in ('no_mail_key', 'account_not_allowed', 'invalid_accounts')), 3,
          'each recorded refusal is audited');

-- 3. a run: its own window, headers, the owner's schedule -------------------------------------------------------------------
select pg_temp.begin_run(pg_temp.slot(4), array[:'acc1']::uuid[]) as r1 \gset
select :'r1'::jsonb ->> 'run_id' as run1, :'r1'::jsonb ->> 'grant_id' as g1 \gset
select is(:'r1'::jsonb ->> 'ok', 'true', 'a due slot with an allowed account and a live key starts');
select is((select status || '/' || scope || '/' || decided_via || '/' || opened_by || '/' || api_key_id::text
             from public.mail_grants where id = :'g1'),
          'open/headers/schedule/owner/' || :'atlas_key', 'the run window: open, headers, schedule, on Atlas''s key');
select ok((select expires_at <= now() + interval '10 minutes' from public.mail_grants where id = :'g1'),
          'the run window lasts 10 minutes at most');
select is(pg_temp.begin_run(pg_temp.slot(4), array[:'acc1']::uuid[]) ->> 'reason', 'already_run',
          'the same slot does not start twice');
select is(tests.sqlstate_as('postgres', format($$update public.mail_grants set scope = 'content' where id = %L$$, :'g1')),
          '23514', 'a run window can never be content');

-- 4. Atlas's key cannot use a run window ---------------------------------------------------------------------------------
select is(pg_temp.atlas_use('list') ->> 'reason', 'no_open_window', 'Atlas cannot list on a digest run''s window');
select is(pg_temp.atlas_use('body') ->> 'reason', 'no_open_window', 'nor read a body');
select is((select headers_listed from public.mail_grants where id = :'g1'), 0, 'and the run window counted nothing for it');
-- 115's refusal fold (A3) survives 116's restatement: the second identical refusal within a minute
-- adds to `repeats` on the first row instead of writing a new one.
select is((select count(*)::int || '/' || max(repeats) from public.mail_grant_uses
            where api_key_id = :'atlas_key' and reason = 'no_open_window'), '1/1',
          'a repeated refusal within a minute raises repeats, no new row (115''s fold kept)');

-- 5. reads of the run --------------------------------------------------------------------------------------------------
select is(pg_temp.use_run(:'run1', :'acc1', '{11,12,13}') ->> 'ok', 'true', 'a run records its listing');
select is((select coalesce(api_key_id::text, 'null') || '/' || action || '/' || messages || '/' || outcome || '/' || grant_id::text
             from public.mail_grant_uses where grant_id = :'g1' order by id desc limit 1),
          'null/list/3/allowed/' || :'g1', 'one use row: no key, list, 3 messages, on the run window');
select is((select headers_listed from public.mail_grants where id = :'g1'), 3, 'the window counts the headers');
select is((select count(*)::int from public.audit_log where action = 'mail.digest_list' and outcome = 'allowed'
             and metadata ->> 'run_id' = :'run1'), 1, 'the read is audited (system, counts and UIDs)');
select is(pg_temp.use_run(:'run1', :'acc2', '{1}') ->> 'reason', 'account_not_allowed',
          'a read of an account the run does not cover is refused');
select is(pg_temp.use_run(:'run1', :'acc1', (select array_agg(x::bigint) from generate_series(1, 51) x)) ->> 'reason',
          'invalid_request', 'more than 50 UIDs in one row is refused');
select is((select count(*)::int from public.mail_grant_uses where grant_id = :'g1' and outcome = 'refused'), 2,
          'refused reads are written too');
select is((select count(*)::int from public.mail_grant_uses
            where api_key_id = :'atlas_key' and at > now() - interval '1 minute' and grant_id = :'g1'), 0,
          'the digest''s reads never count towards Atlas''s 10 calls a minute');

-- 6. the run ends: the window closes, the digest is kept ------------------------------------------------------------------
select is(pg_temp.finish_run(:'run1', 'ok', '{"total": 3, "accounts": [], "messages": [{"subject": "Olá", "from": "a"}]}') ->> 'ok',
          'true', 'the run finishes');
select is((select status || '/' || closed_reason from public.mail_grants where id = :'g1'), 'closed/run_ended',
          'its window is closed as run_ended');
select is((select status || '/' || (digest ->> 'total') from public.mail_digests where id = :'run1'), 'ok/3',
          'the digest is stored');
select is(pg_temp.use_run(:'run1', :'acc1', '{14}') ->> 'reason', 'no_run', 'a finished run reads nothing more');
select is(pg_temp.finish_run(:'run1', 'ok', '{}') ->> 'reason', 'no_run', 'and does not finish twice');

-- 7. headers only, to the last line ---------------------------------------------------------------------------------------
select pg_temp.begin_run(pg_temp.slot(5), array[:'acc1']::uuid[]) ->> 'run_id' as run2 \gset
select grant_id as g2 from public.mail_digests where id = :'run2' \gset
select is(pg_temp.finish_run(:'run2', 'ok', '{"total": 1, "messages": [{"subject": "x", "text": "corpo"}]}') ->> 'reason',
          'invalid_digest', 'a digest with a body-like key is refused');
select is((select status || '/' || reason || '/' || coalesce(digest::text, 'null') from public.mail_digests where id = :'run2'),
          'failed/invalid_digest/null', 'the run fails and keeps nothing');
select is((select status || '/' || closed_reason from public.mail_grants where id = :'g2'), 'closed/run_ended',
          'and its window is closed all the same');
select is(tests.sqlstate_as('postgres', format(
            $$update public.mail_digests set digest = '{"messages": [{"snippet": "x"}]}' where id = %L$$, :'run1')),
          '23514', 'the table itself refuses a body-like key');
select is(tests.sqlstate_as('postgres', format(
            $$update public.mail_digests set digest = '{"messages": [{"subject": "say \"text\": hi"}]}' where id = %L$$, :'run1')),
          '00000', 'a subject that merely contains "text": is not a body key');

-- 8. housekeeping: a stuck run is marked, old runs go -----------------------------------------------------------------------
select pg_temp.begin_run(pg_temp.slot(6), array[:'acc1']::uuid[]) ->> 'run_id' as run3 \gset
update public.mail_digests set started_at = now() - interval '20 minutes' where id = :'run3';
update public.mail_digests set started_at = now() - interval '31 days' where id = :'run2';
select pg_temp.begin_run(pg_temp.slot(7), array[:'acc1']::uuid[]) ->> 'run_id' as run4 \gset
select is((select status || '/' || reason from public.mail_digests where id = :'run3'), 'failed/interrupted',
          'a run stuck for 15 minutes is marked failed');
select is((select count(*)::int from public.mail_digests where id = :'run2'), 0, 'a run over 30 days old is deleted');

-- 9. the owner's own window still works for Atlas ----------------------------------------------------------------------------------
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc1'), :'admin_id') ->> 'grant_id' as gj \gset
select is(pg_temp.atlas_use('list') ->> 'grant_id', :'gj', 'with the owner''s window open, Atlas lists on that window, not the run''s');

-- 10. "Stop everything" stops the digest ---------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', $$select public.kill_switch('test 117')$$, tests.claims(:'admin_id')), '00000',
          'kill_switch succeeds while a run is open');
select is((select status || '/' || closed_reason from public.mail_grants
            where id = (select grant_id from public.mail_digests where id = :'run4')), 'closed/key_suspended',
          'the run window closes with the key');
select is(pg_temp.use_run(:'run4', :'acc1', '{21}') ->> 'reason', 'no_open_window', 'the run reads nothing more');
select is(pg_temp.begin_run(pg_temp.slot(8), array[:'acc1']::uuid[]) ->> 'reason', 'no_mail_key',
          'and no new run starts while the keys are suspended');

-- 11. what the owner sees --------------------------------------------------------------------------------------------------------
select is(tests.value_as('authenticated', format('select count(*) from public.mail_digests where id = %L', :'run1'),
                         tests.claims(:'viewer_id')), '0', 'another user sees no digest');

select * from finish();
rollback;
