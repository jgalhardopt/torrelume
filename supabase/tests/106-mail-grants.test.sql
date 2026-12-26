-- 102 — mail_grants (ADR-0026 + A1): only Atlas's global key may hold a mail scope; Atlas asks, only
-- the owner's session decides; a window covers its accounts, scope, length and counts; every call is
-- recorded; "Stop everything" closes the windows and resuming the keys reopens none.
begin;
set local search_path = tests, public, extensions;
select plan(67);

select tests.make_user('mg-admin@test.local', true) as admin_id \gset
select tests.make_user('mg-viewer@test.local', false) as viewer_id \gset

-- Atlas's agent row (setup or the seed may have made it already).
insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset
select tests.make_agent('mg-dev') as dev_agent \gset

insert into public.api_keys (name, key_hash, key_prefix, scopes)
values ('atlas-test', tests.sha256('gsk_mgatlas'), 'gsk_mgat', '{agent:read,agent:act}')
returning id as atlas_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('dev-test', tests.sha256('gsk_mgdev'), 'gsk_mgdv', '{agent:read}', :'dev_agent')
returning id as dev_key \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Allowed', 'a@example.test', 'imap.example.test', 'smtp.example.test', 'a@example.test')
returning id as acc1 \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Not allowed', 'b@example.test', 'imap.example.test', 'smtp.example.test', 'b@example.test')
returning id as acc2 \gset

-- Calls as the Agent API (service_role) and as the owner / another user, returning the jsonb answer.
create function pg_temp.req(p_key text, p_accs uuid[], p_scope text, p_min int) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_request(%L, %L::uuid[], %L::public.mail_grant_scope, %s, %L)::text',
    tests.sha256(p_key), p_accs, p_scope, p_min, 'test'))::jsonb;
$$;
create function pg_temp.use(p_key text, p_acc uuid, p_action text, p_n int) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_use(%L, %L::uuid, %L, %s, %L, %L::bigint[])::text',
    tests.sha256(p_key), p_acc, p_action, p_n, 'INBOX', '{1,2}'))::jsonb;
$$;
create function pg_temp.admin(p_sql text, p_user uuid) returns jsonb language sql as $$
  select tests.value_as('authenticated', p_sql, tests.claims(p_user))::jsonb;
$$;
-- Forget the last minute of calls, so the 10-a-minute limit only bites where it is tested.
create function pg_temp.cool() returns void language sql as $$
  update public.mail_grant_uses set at = at - interval '2 minutes';
$$;

-- 1. shape, RLS, privileges ------------------------------------------------------------------------------
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.mail_grants'::regclass, 'public.mail_grant_uses'::regclass,
                          'public.mail_agent_accounts'::regclass)), 'RLS is on for the three tables');
select is((select string_agg(r || ':' || t || ':' || p, ',')
             from unnest(array['anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.mail_grants', 'public.mail_grant_uses', 'public.mail_agent_accounts']) t,
                  unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
            where has_table_privilege(r, t, p)), null, 'no API role writes any of the three tables directly');
select ok(not has_table_privilege('anon', 'public.mail_grants', 'SELECT'), 'anon cannot read mail_grants');
select is((select string_agg(r || ':' || f, ',' order by r, f)
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.mail_account_set_atlas_access(uuid,boolean)',
                               'public.mail_grant_request(text,uuid[],public.mail_grant_scope,integer,text)',
                               'public.mail_grant_decide(uuid,boolean,integer,public.mail_grant_scope)',
                               'public.mail_grant_open(uuid[],public.mail_grant_scope,integer,text)',
                               'public.mail_grant_close(uuid)',
                               'public.mail_grant_use(text,uuid,text,integer,text,bigint[])',
                               'public.mail_key_check(text)', 'public.api_keys_close_mail_grants()',
                               'public.api_keys_mail_scopes_guard()', 'public.api_keys_mail_scopes_audit()']) f
            where has_function_privilege(r, f, 'EXECUTE')),
          'authenticated:public.mail_account_set_atlas_access(uuid,boolean),'
          'authenticated:public.mail_grant_close(uuid),'
          'authenticated:public.mail_grant_decide(uuid,boolean,integer,public.mail_grant_scope),'
          'authenticated:public.mail_grant_open(uuid[],public.mail_grant_scope,integer,text),'
          'service_role:public.mail_grant_request(text,uuid[],public.mail_grant_scope,integer,text),'
          'service_role:public.mail_grant_use(text,uuid,text,integer,text,bigint[])',
          'the owner''s four functions for authenticated, request and use for service_role, nothing else');
select is((select count(*)::int from pg_proc
            where proname in ('mail_account_set_atlas_access', 'mail_grant_request', 'mail_grant_decide',
                              'mail_grant_open', 'mail_grant_close', 'mail_grant_use', 'mail_key_check',
                              'api_keys_close_mail_grants', 'api_keys_mail_scopes_guard',
                              'api_keys_mail_scopes_audit')
              and pronamespace = 'public'::regnamespace and prosecdef and proconfig @> array['search_path=""']),
          10, 'all ten are security definer with an empty search_path');

-- 2. only Atlas's global key may hold a mail scope ---------------------------------------------------------
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{mail:read}' where id = %L$$, :'dev_key')),
          '42501', 'another agent''s key cannot get mail:read');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set scopes = scopes || '{mail:read}' where id = %L$$, :'atlas_key')),
          '42501', 'a key with no agent cannot get mail:read');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set agent_id = %L, scopes = scopes || '{mail:draft}' where id = %L$$, :'atlas_agent', :'atlas_key')),
          '23514', 'mail:draft without mail:read is refused');
update public.api_keys set agent_id = :'atlas_agent', scopes = scopes || '{mail:read}' where id = :'atlas_key';
select ok((select 'mail:read' = any (scopes) from public.api_keys where id = :'atlas_key'),
          'Atlas''s global key takes mail:read');
select is((select metadata ->> 'to' from public.audit_log where action = 'api_key.mail_scopes'
            and resource = 'api_key:' || :'atlas_key' order by id desc limit 1), '["mail:read"]',
          'the scope change is audited');
select is(tests.sqlstate_as('postgres', format(
            $$insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
              values ('atlas-2', %L, 'gsk_mga2', '{mail:read}', %L)$$, tests.sha256('gsk_mgatlas2'), :'atlas_agent')),
          '23505', 'a second live key with mail:read is refused');
select is(tests.sqlstate_as('postgres', format($$update public.api_keys set agent_id = %L where id = %L$$, :'dev_agent', :'atlas_key')),
          '42501', 'the mail key cannot be moved to another agent');
select is(tests.sqlstate_as('authenticated', format($$update public.api_keys set scopes = scopes || '{mail:read}' where id = %L$$, :'dev_key'),
                            tests.claims(:'admin_id')), '42501', 'not even the owner''s session puts it on another agent''s key');

-- 3. which accounts Atlas may be given ----------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', format($$select public.mail_account_set_atlas_access(%L, true)$$, :'acc1'),
                            tests.claims(:'viewer_id')), '42501', 'a non-admin user cannot allow an account');
select is(tests.sqlstate_as('service_role', format($$select public.mail_account_set_atlas_access(%L, true)$$, :'acc1')),
          '42501', 'service_role cannot allow an account');
select is(pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc1'), :'admin_id') ->> 'ok',
          'true', 'the owner allows the first account');
select is((select count(*)::int from public.mail_agent_accounts), 1, 'one account allowed, the other not');

-- 4. Atlas asks --------------------------------------------------------------------------------------------
select is(pg_temp.req('gsk_nobody', array[:'acc1']::uuid[], 'headers', 30) ->> 'reason', 'unknown_key', 'an unknown key cannot ask');
select is(pg_temp.req('gsk_mgdev', array[:'acc1']::uuid[], 'headers', 30) ->> 'reason', 'not_mail_key', 'another agent cannot ask');
select is(pg_temp.req('gsk_mgatlas', array[:'acc2']::uuid[], 'headers', 30) ->> 'reason', 'account_not_allowed',
          'Atlas cannot ask for an account the owner has not allowed');
select is(pg_temp.req('gsk_mgatlas', array[:'acc1']::uuid[], 'headers', 121) ->> 'reason', 'invalid_minutes',
          'more than 2 hours cannot be asked for');
select pg_temp.req('gsk_mgatlas', array[:'acc1']::uuid[], 'headers', 30) ->> 'grant_id' as g1 \gset
select is((select status::text from public.mail_grants where id = :'g1'), 'pending', 'a valid request waits for the owner');
select is(pg_temp.req('gsk_mgatlas', array[:'acc1']::uuid[], 'headers', 30) ->> 'reason', 'pending_exists',
          'only one request waits at a time');
select is((select count(*)::int from public.audit_log where action = 'mail.grant_request' and outcome = 'refused'
             and reason in ('unknown_key', 'not_mail_key', 'account_not_allowed', 'invalid_minutes', 'pending_exists')), 5,
          'each refused request is audited');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 5) ->> 'reason', 'no_open_window', 'a pending request reads nothing');

-- 5. only the owner decides --------------------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role', format($$select public.mail_grant_decide(%L, true)$$, :'g1')), '42501',
          'service_role (the Agent API) cannot decide');
select is(tests.sqlstate_as('authenticated', format($$select public.mail_grant_decide(%L, true)$$, :'g1'),
                            tests.claims(:'viewer_id')), '42501', 'a non-admin user cannot decide');
select is(tests.sqlstate_as('anon', format($$select public.mail_grant_decide(%L, true)$$, :'g1')), '42501', 'anon cannot decide');
select is(pg_temp.admin(format($$select public.mail_grant_decide(%L, true, 30, 'content')::text$$, :'g1'), :'admin_id') ->> 'reason',
          'scope_wider_than_requested', 'the owner cannot grant content on a headers request');
select is(pg_temp.admin(format($$select public.mail_grant_decide(%L, true, 121)::text$$, :'g1'), :'admin_id') ->> 'reason',
          'invalid_minutes', 'nor more than 2 hours');
select is(pg_temp.admin(format($$select public.mail_grant_decide(%L, true, 120)::text$$, :'g1'), :'admin_id') ->> 'status',
          'open', 'the owner opens it for 2 hours');
select ok((select decided_via = 'web' and expires_at = opened_at + interval '2 hours' and scope = 'headers'
             from public.mail_grants where id = :'g1'), 'open, by web, headers, 2 hours exactly');
select is(tests.sqlstate_as('postgres', format($$update public.mail_grants set expires_at = opened_at + interval '3 hours' where id = %L$$, :'g1')),
          '23514', 'the table itself refuses a window over 2 hours');

-- 6. using a headers window ----------------------------------------------------------------------------------
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 7) ->> 'ok', 'true', 'Atlas lists headers in the window');
select is((select headers_listed from public.mail_grants where id = :'g1'), 7, 'counted in messages');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'body', 1) ->> 'reason', 'scope_headers_only', 'a body needs a content window');
select is(pg_temp.use('gsk_mgatlas', :'acc2', 'list', 1) ->> 'reason', 'account_not_allowed', 'another account is refused');
select is(pg_temp.use('gsk_mgdev', :'acc1', 'list', 1) ->> 'reason', 'not_mail_key', 'another agent''s key reads nothing');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'draft', 1) ->> 'reason', 'no_draft_scope', 'no draft without mail:draft');
select is((select count(*)::int from public.mail_grant_uses where outcome = 'refused'), 5, 'refused calls are recorded too');
select is((select count(*)::int from public.audit_log where action like 'mail.%' and action in ('mail.list', 'mail.body', 'mail.draft')), 6,
          'and every call has its audit row');

-- 7. a content window the owner opens first; limits counted in messages ---------------------------------------------
select pg_temp.cool();
update public.api_keys set scopes = scopes || '{mail:draft}' where id = :'atlas_key';
select is(tests.sqlstate_as('service_role', format($$select public.mail_grant_open(array[%L]::uuid[], 'content', 30)$$, :'acc1')),
          '42501', 'service_role cannot open a window');
select is(pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'content', 30)::text$$, :'acc2'), :'admin_id') ->> 'reason',
          'account_not_allowed', 'the owner cannot open one on an account not allowed for Atlas');
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'content', 30)::text$$, :'acc1'), :'admin_id') ->> 'grant_id' as g2 \gset
select is((select opened_by || '/' || status from public.mail_grants where id = :'g2'), 'owner/open', 'the owner''s own window is open');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'body', 15) ->> 'bodies_left', '5', '15 bodies read, 5 left');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'body', 6) ->> 'reason', 'window_limit_reached', '6 more would pass 20: refused');
select is((select bodies_read from public.mail_grants where id = :'g2'), 15, 'the refused call counted nothing');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'draft', 1) ->> 'ok', 'true', 'a draft in a content window the owner opened');
select is((select drafts_saved from public.mail_grants where id = :'g2'), 1, 'the draft is counted');

-- 8. ten calls a minute ----------------------------------------------------------------------------------------
select pg_temp.cool();
select pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) from generate_series(1, 10);
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) ->> 'reason', 'rate_limited', 'the eleventh call in a minute is refused');

-- 9. expiry, closing, lapsing ------------------------------------------------------------------------------------
select pg_temp.cool();
update public.mail_grants set opened_at = now() - interval '3 hours', expires_at = now() - interval '1 hour',
                              decided_at = now() - interval '3 hours'
 where id in (:'g1', :'g2');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) ->> 'reason', 'no_open_window', 'an expired window covers nothing');
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc1'), :'admin_id') ->> 'grant_id' as g3 \gset
select is(tests.sqlstate_as('authenticated', format($$select public.mail_grant_close(%L)$$, :'g3'), tests.claims(:'viewer_id')),
          '42501', 'a non-admin user cannot close a window');
select is(pg_temp.admin(format($$select public.mail_grant_close(%L)::text$$, :'g3'), :'admin_id') ->> 'status', 'closed', 'the owner closes it');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) ->> 'reason', 'no_open_window', 'a closed window covers nothing');
select pg_temp.req('gsk_mgatlas', array[:'acc1']::uuid[], 'content', 30) ->> 'grant_id' as g4 \gset
update public.mail_grants set requested_at = now() - interval '20 minutes', pending_until = now() - interval '5 minutes'
 where id = :'g4';
select is(pg_temp.admin(format($$select public.mail_grant_decide(%L, true)::text$$, :'g4'), :'admin_id') ->> 'reason',
          'pending_expired', 'a request left 15 minutes can no longer be allowed');
select pg_temp.req('gsk_mgatlas', array[:'acc1']::uuid[], 'content', 30) ->> 'grant_id' as g5 \gset
select ok(:'g5' <> '' and (select status = 'pending' from public.mail_grants where id = :'g5'), 'Atlas can ask again after a lapse');
select is(pg_temp.admin(format($$select public.mail_grant_decide(%L, false)::text$$, :'g5'), :'admin_id') ->> 'status',
          'refused', 'the owner refuses a request');

-- 10. taking an account back ------------------------------------------------------------------------------------
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc1'), :'admin_id') ->> 'grant_id' as g6 \gset
select pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, false)::text$$, :'acc1'), :'admin_id');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) ->> 'reason', 'account_not_allowed',
          'an open window stops covering an account the owner takes back');
select pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc1'), :'admin_id');

-- 11. "Stop everything" closes the windows; resuming the keys reopens none ---------------------------------
select pg_temp.req('gsk_mgatlas', array[:'acc1']::uuid[], 'headers', 30) ->> 'grant_id' as g7 \gset
select is(tests.sqlstate_as('authenticated', $$select public.kill_switch('test 106')$$, tests.claims(:'admin_id')), '00000',
          'kill_switch succeeds with a window open and a request waiting');
select is((select status || '/' || closed_reason from public.mail_grants where id = :'g6'), 'closed/key_suspended',
          'the open window is closed');
select is((select status || '/' || closed_reason from public.mail_grants where id = :'g7'), 'refused/key_suspended',
          'the waiting request is refused');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) ->> 'reason', 'key_suspended', 'the suspended key reads nothing');
select is(tests.sqlstate_as('authenticated', $$select public.global_keys_resume('test 106')$$, tests.claims(:'admin_id')), '00000',
          'global_keys_resume succeeds');
select is((select count(*)::int from public.mail_grants where status in ('open', 'pending')), 0, 'and reopens no window');
select is(pg_temp.use('gsk_mgatlas', :'acc1', 'list', 1) ->> 'reason', 'no_open_window', 'Atlas needs a new window');

-- 12. a revoked key: its windows close; its mail scope no longer blocks a new key ---------------------------------
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc1'), :'admin_id') ->> 'grant_id' as g8 \gset
update public.api_keys set revoked_at = now() where id = :'atlas_key';
select is((select status || '/' || closed_reason from public.mail_grants where id = :'g8'), 'closed/key_revoked',
          'revoking the key closes its window');
select is(tests.sqlstate_as('postgres', format(
            $$insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
              values ('atlas-2', %L, 'gsk_mga2', '{mail:read}', %L)$$, tests.sha256('gsk_mgatlas2'), :'atlas_agent')),
          '00000', 'a new Atlas key can take mail:read once the old one is revoked');

select * from finish();
rollback;
