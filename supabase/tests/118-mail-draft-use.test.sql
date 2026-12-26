-- 114 — mail_draft_use (ADR-0026 D9 + A5): Atlas's reply draft is allowed only to a message whose text
-- it read in the window the draft is charged to; everything else is mail_grant_use of 102 (key,
-- mail:draft, account, content window the owner opened, 10 a window, 10 a minute).
-- One mail_grant_uses row and one audit_log row per call, with the draft's Message-ID, never text.
begin;
set local search_path = tests, public, extensions;
select plan(45);

select tests.make_user('md-admin@test.local', true) as admin_id \gset

insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset
select tests.make_agent('md-dev') as dev_agent \gset

insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('md-atlas', tests.sha256('gsk_mdatlas'), 'gsk_mdat', '{agent:read,agent:act,mail:read,mail:draft}',
        :'atlas_agent')
returning id as atlas_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('md-dev', tests.sha256('gsk_mddev'), 'gsk_mddv', '{agent:read}', :'dev_agent')
returning id as dev_key \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('MD allowed', 'md-a@example.test', 'imap.example.test', 'smtp.example.test', 'md-a@example.test')
returning id as acc1 \gset
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('MD other', 'md-b@example.test', 'imap.example.test', 'smtp.example.test', 'md-b@example.test')
returning id as acc2 \gset

create function pg_temp.admin(p_sql text) returns jsonb language sql as $$
  select tests.value_as('authenticated', p_sql,
                        tests.claims((select id from auth.users where email = 'md-admin@test.local')))::jsonb;
$$;
-- A text read (mail_get with content=1) of one UID in a folder.
create function pg_temp.body(p_key text, p_acc uuid, p_folder text, p_uid bigint) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_use(%L, %L::uuid, %L, 1, %L, %L::bigint[])::text',
    tests.sha256(p_key), p_acc, 'body', p_folder, array[p_uid]))::jsonb;
$$;
create function pg_temp.list(p_key text, p_acc uuid, p_folder text, p_uid bigint) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_use(%L, %L::uuid, %L, 1, %L, %L::bigint[])::text',
    tests.sha256(p_key), p_acc, 'list', p_folder, array[p_uid]))::jsonb;
$$;
create function pg_temp.draft(p_key text, p_acc uuid, p_folder text, p_uid bigint, p_mid text) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_draft_use(%L, %L::uuid, %L, %s, %L)::text',
    tests.sha256(p_key), p_acc, p_folder, coalesce(p_uid::text, 'null'), p_mid))::jsonb;
$$;
-- Forget the last minute of this test's calls, so the 10-a-minute limit only bites where tested.
create function pg_temp.cool() returns void language sql as $$
  update public.mail_grant_uses set at = at - interval '2 minutes'
   where api_key_id in (select id from public.api_keys where name in ('md-atlas', 'md-dev'));
$$;
create function pg_temp.drafts(p_grant uuid) returns int language sql as $$
  select drafts_saved from public.mail_grants where id = p_grant;
$$;

-- 1. shape and privileges ------------------------------------------------------------------------------------
select has_column('public', 'mail_grant_uses', 'draft_message_id', 'mail_grant_uses has draft_message_id');
select is((select string_agg(r, ',' order by r)
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, 'public.mail_draft_use(text,uuid,text,bigint,text)', 'EXECUTE')),
          'service_role', 'only service_role (the Agent API) may call mail_draft_use');
select ok((select prosecdef from pg_proc where oid = 'public.mail_draft_use(text,uuid,text,bigint,text)'::regprocedure),
          'mail_draft_use is security definer');
select is(tests.sqlstate_as('postgres', format(
            $$insert into public.mail_grant_uses (api_key_id, action, messages, outcome, draft_message_id)
              values (%L, 'list', 0, 'allowed', '<x@y>')$$, :'atlas_key')),
          '23514', 'a Message-ID only on a draft row');

-- 2. no window yet, other keys -----------------------------------------------------------------------------------
select pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc1'));
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<a1@atlas.torrelume>') ->> 'reason', 'no_open_window',
          'no window: refused, with the reason of mail_grant_use');
select is(pg_temp.draft('gsk_mddev', :'acc1', 'INBOX', 7, '<a2@atlas.torrelume>') ->> 'reason', 'not_mail_key',
          'another agent''s key saves nothing');
select is(pg_temp.draft('gsk_nobody', :'acc1', 'INBOX', 7, '<a3@atlas.torrelume>') ->> 'reason', 'unknown_key',
          'an unknown key saves nothing');
select is(pg_temp.draft('gsk_mdatlas', :'acc2', 'INBOX', 7, '<a4@atlas.torrelume>') ->> 'reason', 'account_not_allowed',
          'an account not open to Atlas: refused');

-- 3. a headers window: no draft --------------------------------------------------------------------------------
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc1')) ->> 'grant_id' as gh \gset
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<b1@atlas.torrelume>') ->> 'reason', 'scope_headers_only',
          'a headers-only window: refused');
select is(pg_temp.drafts(:'gh'), 0, 'and counted nothing');
select pg_temp.admin(format($$select public.mail_grant_close(%L)::text$$, :'gh'));

-- 4. a content window: the reply must be to a text Atlas read in it ---------------------------------------------
select pg_temp.cool();
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'content', 30)::text$$, :'acc1')) ->> 'grant_id' as g1 \gset
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<c1@atlas.torrelume>') ->> 'reason', 'reply_not_read',
          'a reply to a message not read: refused');
select is(pg_temp.drafts(:'g1'), 0, 'the refusal counted no draft');
select ok((select outcome = 'refused' and reason = 'reply_not_read' and grant_id = :'g1'::uuid
                  and uids = '{7}' and folder = 'INBOX' and messages = 1 and draft_message_id = '<c1@atlas.torrelume>'
             from public.mail_grant_uses where api_key_id = :'atlas_key' order by id desc limit 1),
          'its refused row: window, UID, folder, Message-ID');
select ok((select outcome = 'refused' and reason = 'reply_not_read' and metadata ->> 'draft_message_id' = '<c1@atlas.torrelume>'
             from public.audit_log where action = 'mail.draft' and actor_key_prefix = 'gsk_mdat'
            order by id desc limit 1),
          'and its refused audit_log row');

select is(pg_temp.list('gsk_mdatlas', :'acc1', 'INBOX', 8) ->> 'ok', 'true', 'Atlas sees the headers of UID 8');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 8, '<c2@atlas.torrelume>') ->> 'reason', 'reply_not_read',
          'headers seen is not a message read');
select is(pg_temp.body('gsk_mdatlas', :'acc1', 'INBOX', 7) ->> 'ok', 'true', 'Atlas reads the text of UID 7');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'Archive', 7, '<c3@atlas.torrelume>') ->> 'reason', 'reply_not_read',
          'UID 7 of another folder was not read');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 9, '<c4@atlas.torrelume>') ->> 'reason', 'reply_not_read',
          'another UID was not read');

select pg_temp.cool();
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<c5@atlas.torrelume>') ->> 'drafts_left', '9',
          'a reply to the message read: allowed, 9 left');
select is(pg_temp.drafts(:'g1'), 1, 'counted on the window');
select ok((select outcome = 'allowed' and action = 'draft' and grant_id = :'g1'::uuid and uids = '{7}'
                  and folder = 'INBOX' and draft_message_id = '<c5@atlas.torrelume>'
             from public.mail_grant_uses where api_key_id = :'atlas_key' order by id desc limit 1),
          'its allowed row carries the window, the replied UID and the draft''s Message-ID');
select ok((select outcome = 'allowed' and metadata -> 'uids' = '[7]'
             from public.audit_log where action = 'mail.draft' and actor_key_prefix = 'gsk_mdat'
            order by id desc limit 1),
          'and its allowed audit_log row');
select is((select count(*)::int from public.mail_grant_uses where api_key_id = :'atlas_key' and action = 'draft'),
          (select count(*)::int from public.audit_log where action = 'mail.draft' and actor_key_prefix = 'gsk_mdat'),
          'one audit_log row for every draft row');
select is((select count(*)::int from public.mail_grant_uses
            where api_key_id = :'atlas_key' and draft_message_id = '<c5@atlas.torrelume>'), 1,
          'the Message-ID landed on exactly one row');

-- 5. invalid input: refused, still recorded ---------------------------------------------------------------------
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, 'no-angle-brackets') ->> 'reason', 'invalid_request',
          'a malformed Message-ID: refused');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', null, '<d1@atlas.torrelume>') ->> 'reason', 'invalid_request',
          'no UID to reply to: refused');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 4294967296, '<d2@atlas.torrelume>') ->> 'reason', 'invalid_request',
          'a UID over 2^32-1: refused');
select is((select count(*)::int from public.mail_grant_uses
            where api_key_id = :'atlas_key' and reason = 'invalid_request' and action = 'draft'), 3,
          'each with its row');
select is(pg_temp.drafts(:'g1'), 1, 'and none counted');

-- 6. no mail:draft on the key --------------------------------------------------------------------------------------
select pg_temp.cool();
update public.api_keys set scopes = array_remove(scopes, 'mail:draft') where id = :'atlas_key';
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<e1@atlas.torrelume>') ->> 'reason', 'no_draft_scope',
          'without mail:draft: refused');
update public.api_keys set scopes = scopes || '{mail:draft}' where id = :'atlas_key';

-- 7. 10 drafts per window -------------------------------------------------------------------------------------------
select pg_temp.cool();
select pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, format('<f%s@atlas.torrelume>', n)) from generate_series(1, 8) n;
select pg_temp.cool();
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<f9@atlas.torrelume>') ->> 'drafts_left', '0',
          'the tenth draft is allowed, none left');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<f10@atlas.torrelume>') ->> 'reason', 'window_limit_reached',
          'the eleventh draft in the window is refused');
select is(pg_temp.drafts(:'g1'), 10, 'the window stays at 10');

-- 8. ten calls a minute -------------------------------------------------------------------------------------------
select pg_temp.cool();
select pg_temp.list('gsk_mdatlas', :'acc1', 'INBOX', 1) from generate_series(1, 10);
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<g1@atlas.torrelume>') ->> 'reason', 'rate_limited',
          'the eleventh call in a minute is refused');

-- 9. a read in a closed window does not carry over -----------------------------------------------------------------
select pg_temp.cool();
select pg_temp.admin(format($$select public.mail_grant_close(%L)::text$$, :'g1'));
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'content', 30)::text$$, :'acc1')) ->> 'grant_id' as g2 \gset
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<h1@atlas.torrelume>') ->> 'reason', 'reply_not_read',
          'UID 7 was read in a window now closed: refused in the new one');
select is(pg_temp.body('gsk_mdatlas', :'acc1', 'INBOX', 7) ->> 'ok', 'true', 'read again in the new window');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<h2@atlas.torrelume>') ->> 'ok', 'true', 'then the reply is allowed');
select is(pg_temp.drafts(:'g2'), 1, 'counted on the new window');

-- 9b. a loop of unread UIDs stays under the 10-a-minute limit ----------------------------------------------
select pg_temp.cool();
select pg_temp.list('gsk_mdatlas', :'acc1', 'INBOX', 1) from generate_series(1, 10);
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 99, '<k1@atlas.torrelume>') ->> 'reason', 'rate_limited',
          'an unread UID in a window with room: the eleventh call in a minute is rate_limited, not another row of its own');

-- 10. an expired window --------------------------------------------------------------------------------------------
select pg_temp.cool();
update public.mail_grants set opened_at = now() - interval '2 hours', expires_at = now() - interval '1 minute',
                              decided_at = now() - interval '2 hours'
 where id = :'g2';
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<i1@atlas.torrelume>') ->> 'reason', 'no_open_window',
          'an expired window saves nothing');

-- 11. a schedule window never takes a draft --------------------------------------------------------------------------
-- Since migration 116 a schedule window is always `headers` (check mail_grants_schedule_headers; pgTAP
-- 117 proves a `content` one cannot exist), and mail_grant_use leaves schedule windows out for every
-- action. Its refusal is now `no_open_window`, like the expired window just above: cool first, so 115's
-- refusal fold (same key, same reason, within a minute) does not fold this call into that row.
select pg_temp.cool();
insert into public.mail_grants (api_key_id, account_ids, scope, minutes, opened_by, status, decided_via, decided_at,
                                opened_at, expires_at)
values (:'atlas_key', array[:'acc1']::uuid[], 'headers', 30, 'owner', 'open', 'schedule', now(), now(),
        now() + interval '30 minutes')
returning id as gs \gset
insert into public.mail_grant_uses (grant_id, api_key_id, account_id, action, folder, uids, messages, outcome)
values (:'gs', :'atlas_key', :'acc1', 'body', 'INBOX', '{7}', 1, 'allowed');
select is(pg_temp.draft('gsk_mdatlas', :'acc1', 'INBOX', 7, '<j1@atlas.torrelume>') ->> 'ok', 'false',
          'a schedule window: refused, even with the text read in it');
select is(pg_temp.drafts(:'gs'), 0, 'and counted nothing');

-- 12. one row per call, never text --------------------------------------------------------------------------------
select is((select count(*)::int from public.mail_grant_uses where api_key_id = :'atlas_key' and action = 'draft'),
          28, 'every draft call by Atlas left one mail_grant_uses row');
select is((select count(*)::int from public.audit_log where action = 'mail.draft' and actor_key_prefix = 'gsk_mdat'),
          28, 'and one audit_log row');

select * from finish();
rollback;
