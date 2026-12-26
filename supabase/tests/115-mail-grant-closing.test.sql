-- 115 — the end of a mail window (ADR-0026 A3): the closing line is claimed once per window,
-- with counts and labels only; refusals repeated within a minute are folded, never allowed calls.
begin;
set local search_path = tests, public, extensions;
select plan(27);

select tests.make_user('mgc-admin@test.local', true) as admin_id \gset

insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset
select tests.make_agent('mgc-dev') as dev_agent \gset

insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('atlas-115', tests.sha256('gsk_mgcatlas'), 'gsk_mgca', '{agent:read,mail:read}', :'atlas_agent')
returning id as atlas_key \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('dev-115', tests.sha256('gsk_mgcdev'), 'gsk_mgcd', '{agent:read}', :'dev_agent')
returning id as dev_key \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Gmail 115', 'g115@example.test', 'imap.example.test', 'smtp.example.test', 'g115@example.test')
returning id as acc \gset

create function pg_temp.use(p_key text, p_acc uuid, p_action text, p_n int) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_use(%L, %L::uuid, %L, %s, %L, %L::bigint[])::text',
    tests.sha256(p_key), p_acc, p_action, p_n, 'INBOX', '{1}'))::jsonb;
$$;
create function pg_temp.req(p_key text, p_acc uuid) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.mail_grant_request(%L, %L::uuid[], %L::public.mail_grant_scope, 30, %L)::text',
    tests.sha256(p_key), array[p_acc], 'headers', 'test 115'))::jsonb;
$$;
create function pg_temp.admin(p_sql text, p_user uuid) returns jsonb language sql as $$
  select tests.value_as('authenticated', p_sql, tests.claims(p_user))::jsonb;
$$;
create function pg_temp.claim() returns jsonb language sql as $$
  select tests.value_as('service_role', 'select public.mail_grant_closing_claim(100)::text')::jsonb;
$$;
-- This test's windows in a claim answer (the database may hold others).
create function pg_temp.mine(p_claim jsonb, p_ids uuid[]) returns jsonb language sql as $$
  select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(p_claim) e
   where (e ->> 'grant_id')::uuid = any (p_ids);
$$;

-- 1. shape and privileges ---------------------------------------------------------------------------------
select has_column('public', 'mail_grants', 'closing_notified_at', 'mail_grants.closing_notified_at exists');
select col_default_is('public', 'mail_grant_uses', 'repeats', '0', 'mail_grant_uses.repeats defaults to 0');
select is((select string_agg(r, ',' order by r) from unnest(array['public', 'anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, 'public.mail_grant_closing_claim(integer)', 'EXECUTE')),
          'service_role', 'only service_role may claim closing lines');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
            where oid = 'public.mail_grant_closing_claim(integer)'::regprocedure),
          'the claim is security definer with an empty search_path');
select is(tests.sqlstate_as('authenticated', 'select public.mail_grant_closing_claim(10)', tests.claims(:'admin_id')),
          '42501', 'not even the owner''s session calls it (the app uses the service role)');

-- 2. a window that expires is told once, counts and labels only --------------------------------------------
select pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc'), :'admin_id');
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'content', 30)::text$$, :'acc'), :'admin_id')
       ->> 'grant_id' as w1 \gset
select is(pg_temp.use('gsk_mgcatlas', :'acc', 'list', 12) ->> 'ok', 'true', 'Atlas lists 12 headers');
select is(pg_temp.use('gsk_mgcatlas', :'acc', 'body', 3) ->> 'ok', 'true', 'and reads 3 texts');
select is(pg_temp.mine(pg_temp.claim(), array[:'w1']::uuid[]), '[]'::jsonb, 'an open window is not told about');
update public.mail_grants set opened_at = now() - interval '40 minutes', decided_at = now() - interval '40 minutes',
                              expires_at = now() - interval '10 minutes'
 where id = :'w1';
select pg_temp.mine(pg_temp.claim(), array[:'w1']::uuid[]) -> 0 as c1 \gset
select is((:'c1'::jsonb) ->> 'ended_how', 'expired', 'an expired window is claimed as expired');
select is((:'c1'::jsonb) -> 'account_labels', '["Gmail 115"]'::jsonb, 'with the account''s label, never its address');
select is(((:'c1'::jsonb) ->> 'headers_listed') || '/' || ((:'c1'::jsonb) ->> 'bodies_read') || '/' || ((:'c1'::jsonb) ->> 'drafts_saved'),
          '12/3/0', 'and its counts');
select is((:'c1'::jsonb) ->> 'send', 'true', 'a recent window gets its line');
select ok(not ((:'c1'::jsonb) ?| array['reason', 'account_ids', 'uids']), 'no reason text, account ids or UIDs in the answer');
select is(pg_temp.mine(pg_temp.claim(), array[:'w1']::uuid[]), '[]'::jsonb, 'a second claim finds nothing: once per window');
select is((select status::text from public.mail_grants where id = :'w1'), 'open', 'the claim changes no status (expiry stays computed)');

-- 3. closed by the owner; closed after it expired; over 24 h old; never opened -----------------------------------
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc'), :'admin_id')
       ->> 'grant_id' as w2 \gset
select pg_temp.admin(format($$select public.mail_grant_close(%L)::text$$, :'w2'), :'admin_id');
select is(pg_temp.mine(pg_temp.claim(), array[:'w2']::uuid[]) -> 0 ->> 'ended_how', 'owner', 'a window the owner closed says so');

select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc'), :'admin_id')
       ->> 'grant_id' as w3 \gset
update public.mail_grants set opened_at = now() - interval '50 minutes', decided_at = now() - interval '50 minutes',
                              expires_at = now() - interval '20 minutes'
 where id = :'w3';
select pg_temp.admin(format($$select public.mail_grant_close(%L)::text$$, :'w3'), :'admin_id');
select is(pg_temp.mine(pg_temp.claim(), array[:'w3']::uuid[]) -> 0 ->> 'ended_how', 'expired',
          'closed after it had expired: it expired, at its expiry');

select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc'), :'admin_id')
       ->> 'grant_id' as w4 \gset
update public.mail_grants set opened_at = now() - interval '30 hours', decided_at = now() - interval '30 hours',
                              expires_at = now() - interval '29 hours 30 minutes'
 where id = :'w4';
select is(pg_temp.mine(pg_temp.claim(), array[:'w4']::uuid[]) -> 0 ->> 'send', 'false', 'over 24 h old: marked without a line');
select ok((select closing_notified_at is not null from public.mail_grants where id = :'w4'), 'and marked all the same');

select pg_temp.req('gsk_mgcatlas', :'acc') ->> 'grant_id' as p1 \gset
select pg_temp.admin(format($$select public.mail_grant_decide(%L, false)::text$$, :'p1'), :'admin_id');
select is(pg_temp.mine(pg_temp.claim(), array[:'p1']::uuid[]), '[]'::jsonb, 'a refused request never opened: no line');

-- 4. the refusal fold (A3) -------------------------------------------------------------------------------------
select is((select string_agg(pg_temp.use('gsk_mgcdev', :'acc', 'list', 1) ->> 'reason', ',') from generate_series(1, 5)),
          'not_mail_key,not_mail_key,not_mail_key,not_mail_key,not_mail_key', 'every repeated refusal is still answered');
select is((select count(*)::int || '/' || sum(repeats)::int from public.mail_grant_uses where api_key_id = :'dev_key'),
          '1/4', 'five identical refusals in a minute: one row, four repeats');
select is((select count(*)::int from public.audit_log where actor_key_prefix = 'gsk_mgcd' and action = 'mail.list'),
          1, 'and one audit row (the sentinel''s rule reads it)');
update public.mail_grant_uses set at = at - interval '2 minutes' where api_key_id = :'dev_key';
select pg_temp.use('gsk_mgcdev', :'acc', 'list', 1);
select is((select count(*)::int from public.mail_grant_uses where api_key_id = :'dev_key'), 2,
          'a minute later the refusal is written again');

select is((select string_agg(pg_temp.req('gsk_mgcdev', :'acc') ->> 'reason', ',') from generate_series(1, 3)),
          'not_mail_key,not_mail_key,not_mail_key', 'repeated refused requests are answered');
select is((select count(*)::int from public.audit_log where actor_key_prefix = 'gsk_mgcd' and action = 'mail.grant_request'),
          1, 'and written once');

-- Allowed calls are never folded.
select pg_temp.admin(format($$select public.mail_grant_open(array[%L]::uuid[], 'headers', 30)::text$$, :'acc'), :'admin_id')
       ->> 'grant_id' as w5 \gset
update public.mail_grant_uses set at = at - interval '2 minutes' where api_key_id = :'atlas_key';
select pg_temp.use('gsk_mgcatlas', :'acc', 'list', 1) from generate_series(1, 3);
select is((select count(*)::int || '/' || sum(repeats)::int from public.mail_grant_uses
            where api_key_id = :'atlas_key' and grant_id = :'w5'),
          '3/0', 'three allowed calls are three rows');

select * from finish();
rollback;
