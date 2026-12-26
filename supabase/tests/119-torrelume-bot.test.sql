-- Migration 118 — the app's own Telegram bot (ADR-0026 D10 + A6): one-tap buttons are single-use nonces,
-- stored hashed, bound to one request and one exact decision, expiring with the request; a tap
-- decides through the same core as the app (decided_via telegram_torrelume) and spends every button.
begin;
set local search_path = tests, public, extensions;
select plan(47);

select tests.make_user('gb-admin@test.local', true) as admin_id \gset

insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset

insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('atlas-119', tests.sha256('gsk_gbatlas'), 'gsk_gbat', '{agent:read,mail:read}', :'atlas_agent')
returning id as atlas_key \gset

insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Gmail 119', 'g119@example.test', 'imap.example.test', 'smtp.example.test', 'g119@example.test')
returning id as acc \gset

create function pg_temp.svc(p_sql text) returns jsonb language sql as $$
  select tests.value_as('service_role', p_sql)::jsonb;
$$;
create function pg_temp.admin(p_sql text, p_user uuid) returns jsonb language sql as $$
  select tests.value_as('authenticated', p_sql, tests.claims(p_user))::jsonb;
$$;
create function pg_temp.req(p_scope text, p_min int) returns uuid language sql as $$
  select (pg_temp.svc(format(
    'select public.mail_grant_request(%L, %L::uuid[], %L::public.mail_grant_scope, %s, %L)::text',
    tests.sha256('gsk_gbatlas'), (select array[id] from public.mail_accounts where label = 'Gmail 119'),
    p_scope, p_min, 'test 119')) ->> 'grant_id')::uuid;
$$;
-- Three buttons for a request: allow 30, allow 120, refuse; the nonces are '<tag>a30…', '<tag>a120…', '<tag>r…'.
create function pg_temp.nonce(p_tag text, p_kind text) returns text language sql as $$
  select rpad(p_tag || p_kind, 43, 'x');
$$;
create function pg_temp.issue(p_grant uuid, p_tag text) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.mail_grant_bot_issue(%L, %L::jsonb)::text', p_grant,
    jsonb_build_array(
      jsonb_build_object('nonce', pg_temp.nonce(p_tag, 'a30'), 'decision', 'allow', 'minutes', 30),
      jsonb_build_object('nonce', pg_temp.nonce(p_tag, 'a120'), 'decision', 'allow', 'minutes', 120),
      jsonb_build_object('nonce', pg_temp.nonce(p_tag, 'r'), 'decision', 'refuse'))));
$$;
create function pg_temp.tap(p_nonce text) returns jsonb language sql as $$
  select pg_temp.svc(format('select public.mail_grant_bot_decide(%L)::text', p_nonce));
$$;
-- Answer the one pending request so the next request can be made (one pending per key).
create function pg_temp.clear() returns void language sql as $$
  update public.mail_grants set status = 'refused', closed_at = now(), closed_reason = 'refused',
         decided_at = now(), decided_via = 'web'
   where api_key_id = (select id from public.api_keys where name = 'atlas-119') and status = 'pending';
$$;

-- 1. shape and privileges -----------------------------------------------------------------------------------
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.torrelume_bot_nonces'::regclass, 'public.torrelume_bot_messages'::regclass,
                          'public.torrelume_bot_state'::regclass)), 'RLS is on for the three tables');
select is((select string_agg(r || ':' || p, ',' order by r, p)
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
            where has_table_privilege(r, 'public.torrelume_bot_nonces', p)), null,
          'no API role reads or writes the nonces directly');
select is((select string_agg(r || ':' || t || ':' || p, ',' order by r, t, p)
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.torrelume_bot_messages', 'public.torrelume_bot_state']) t,
                  unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
            where has_table_privilege(r, t, p)),
          'service_role:public.torrelume_bot_messages:INSERT,service_role:public.torrelume_bot_messages:SELECT,'
          'service_role:public.torrelume_bot_messages:UPDATE,service_role:public.torrelume_bot_state:SELECT,'
          'service_role:public.torrelume_bot_state:UPDATE',
          'messages and offset: service_role only, no delete');
select is((select string_agg(r || ':' || f, ',' order by r, f)
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.mail_grant_bot_issue(uuid,jsonb)', 'public.mail_grant_bot_decide(text)',
                               'public.mail_grant_decide_core(uuid,boolean,integer,public.mail_grant_scope,public.mail_grant_decided_via)',
                               'public.mail_grant_decide(uuid,boolean,integer,public.mail_grant_scope)']) f
            where has_function_privilege(r, f, 'EXECUTE')),
          'authenticated:public.mail_grant_decide(uuid,boolean,integer,public.mail_grant_scope),'
          'service_role:public.mail_grant_bot_decide(text),service_role:public.mail_grant_bot_issue(uuid,jsonb)',
          'the bot''s two functions for service_role, the core for nobody, the owner''s decide unchanged');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc
            where oid in ('public.mail_grant_bot_issue(uuid,jsonb)'::regprocedure,
                          'public.mail_grant_bot_decide(text)'::regprocedure,
                          'public.mail_grant_decide_core(uuid,boolean,integer,public.mail_grant_scope,public.mail_grant_decided_via)'::regprocedure)),
          'security definer with an empty search_path');
select is(tests.sqlstate_as('authenticated', format('select public.mail_grant_bot_decide(%L)', pg_temp.nonce('zz', 'r')),
                            tests.claims(:'admin_id')),
          '42501', 'not even the owner''s session taps (only the app''s service role, after its from.id check)');
select is((select count(*)::int from public.torrelume_bot_state where id = 1), 1, 'one offset row');

-- 2. issue -------------------------------------------------------------------------------------------------
select pg_temp.admin(format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc'), :'admin_id');
select pg_temp.req('headers', 30) as g1 \gset
select is(pg_temp.issue(:'g1', 'g1') ->> 'ok', 'true', 'three buttons for a waiting request');
select is((select count(*)::int from public.torrelume_bot_nonces where grant_id = :'g1'), 3, 'three rows');
select ok((select bool_and(nonce_hash ~ '^[0-9a-f]{64}$' and nonce_hash <> pg_temp.nonce('g1', 'a30'))
             from public.torrelume_bot_nonces where grant_id = :'g1'), 'only hashes are stored');
select ok((select bool_and(n.expires_at = g.pending_until) from public.torrelume_bot_nonces n
             join public.mail_grants g on g.id = n.grant_id where n.grant_id = :'g1'),
          'every button expires with the request');
select is((select string_agg(coalesce(scope::text, '-'), ',' order by id) from public.torrelume_bot_nonces where grant_id = :'g1'),
          'headers,headers,-', 'allow buttons take the request''s scope');
select is(pg_temp.issue(:'g1', 'g1b') ->> 'reason', 'already_issued', 'a request gets its buttons once');
select is(pg_temp.svc(format('select public.mail_grant_bot_issue(%L, %L::jsonb)::text', :'g1',
            '[{"nonce":"short","decision":"refuse"}]')) ->> 'reason', 'already_issued',
          'still once, whatever is sent');

-- 3. taps that are refused ---------------------------------------------------------------------------------
select is(pg_temp.tap(pg_temp.nonce('nope', 'a30')) ->> 'reason', 'unknown_nonce', 'an unknown nonce is refused');
select is(pg_temp.tap('x') ->> 'reason', 'unknown_nonce', 'a malformed nonce is refused');
select is(pg_temp.tap(encode(extensions.digest(pg_temp.nonce('g1', 'a30'), 'sha256'), 'hex')) ->> 'reason',
          'unknown_nonce', 'the stored hash itself is not a nonce');
select is((select status::text from public.mail_grants where id = :'g1'), 'pending', 'and the request still waits');

-- A content button on a headers request: D10 never issues one; a forged row is refused, not narrowed.
insert into public.torrelume_bot_nonces (grant_id, nonce_hash, decision, scope, minutes, expires_at)
select :'g1', tests.sha256(pg_temp.nonce('g1', 'content')), 'allow', 'content', 30, pending_until
  from public.mail_grants where id = :'g1';
select is(pg_temp.tap(pg_temp.nonce('g1', 'content')) ->> 'reason', 'scope_mismatch',
          'a content tap on a headers request is refused');
select is((select status::text from public.mail_grants where id = :'g1'), 'pending', 'nothing was opened');

-- 4. the tap that decides ------------------------------------------------------------------------------------
select pg_temp.tap(pg_temp.nonce('g1', 'a30')) as t1 \gset
select is((:'t1'::jsonb) ->> 'ok', 'true', 'allow headers for 30 min');
select is((:'t1'::jsonb) ->> 'status', 'open', 'opens the window');
select ok((select decided_via = 'telegram_torrelume' and scope = 'headers' and minutes = 30
                  and expires_at = opened_at + interval '30 minutes'
             from public.mail_grants where id = :'g1'), 'telegram_torrelume, headers, 30 minutes');
select is((select count(*)::int from public.torrelume_bot_nonces where grant_id = :'g1' and used_at is null), 0,
          'every button of the request is spent');
select is((select metadata ->> 'via' from public.audit_log where resource = 'mail_grant:' || :'g1'
              and action = 'mail.grant_decide' and outcome = 'allowed'), 'telegram_torrelume', 'audited as a tap');
select is(pg_temp.tap(pg_temp.nonce('g1', 'a30')) ->> 'reason', 'nonce_used', 'the same button again: used');
select is(pg_temp.tap(pg_temp.nonce('g1', 'r')) ->> 'reason', 'nonce_used', 'Refuse after Allow: used');
select is((select status::text from public.mail_grants where id = :'g1'), 'open', 'the window stays open');
select ok((select count(*) >= 2 from public.audit_log where resource = 'mail_grant:' || :'g1'
              and outcome = 'refused' and reason = 'nonce_used'), 'refused taps are audited');

-- 5. 2 h on a content request; the reverse mismatch ------------------------------------------------------------
select pg_temp.req('content', 15) as g2 \gset
select is(pg_temp.issue(:'g2', 'g2') ->> 'ok', 'true', 'buttons for a content request');
insert into public.torrelume_bot_nonces (grant_id, nonce_hash, decision, scope, minutes, expires_at)
select :'g2', tests.sha256(pg_temp.nonce('g2', 'headers')), 'allow', 'headers', 30, pending_until
  from public.mail_grants where id = :'g2';
select is(pg_temp.tap(pg_temp.nonce('g2', 'headers')) ->> 'reason', 'scope_mismatch',
          'a headers tap on a content request is refused too (the button must say what it grants)');
select is(pg_temp.tap(pg_temp.nonce('g2', 'a120')) ->> 'status', 'open', 'allow content for 2 h');
select ok((select scope = 'content' and minutes = 120 and expires_at = opened_at + interval '2 hours'
             from public.mail_grants where id = :'g2'), 'content, 2 hours (the cap), not the 15 asked');

-- 6. "Refuse" ----------------------------------------------------------------------------------------------
select pg_temp.req('headers', 30) as g3 \gset
select pg_temp.issue(:'g3', 'g3');
select is(pg_temp.tap(pg_temp.nonce('g3', 'r')) ->> 'status', 'refused', 'Refuse refuses');
select ok((select status = 'refused' and decided_via = 'telegram_torrelume' and closed_reason = 'refused'
             from public.mail_grants where id = :'g3'), 'refused by telegram_torrelume');
select is(pg_temp.tap(pg_temp.nonce('g3', 'a30')) ->> 'reason', 'nonce_used', 'Allow after Refuse: used');

-- 7. decided in the app first ---------------------------------------------------------------------------------------
select pg_temp.req('headers', 30) as g4 \gset
select pg_temp.issue(:'g4', 'g4');
select is(pg_temp.admin(format($$select public.mail_grant_decide(%L, true)::text$$, :'g4'), :'admin_id') ->> 'status',
          'open', 'the owner allows it in the app');
select is((select decided_via::text from public.mail_grants where id = :'g4'), 'web', 'decided_via web');
select is(pg_temp.tap(pg_temp.nonce('g4', 'r')) ->> 'reason', 'not_pending', 'a tap after the app: already decided');
select is((select count(*)::int from public.torrelume_bot_nonces where grant_id = :'g4' and used_at is null), 0,
          'and that spends the other buttons');

-- Narrowed in the app (content → headers), then the old content button: already decided, not a mismatch.
select pg_temp.req('content', 30) as g7 \gset
select pg_temp.issue(:'g7', 'g7');
select pg_temp.admin(format($$select public.mail_grant_decide(%L, true, 30, 'headers')::text$$, :'g7'), :'admin_id');
select is(pg_temp.tap(pg_temp.nonce('g7', 'a30')) ->> 'reason', 'not_pending',
          'a content tap after the owner narrowed it in the app: already decided (not scope_mismatch)');
select is((select count(*)::int from public.torrelume_bot_nonces where grant_id = :'g7' and used_at is null), 0,
          'and its buttons are spent');

-- 8. expired --------------------------------------------------------------------------------------------------------
select pg_temp.req('headers', 30) as g5 \gset
select pg_temp.issue(:'g5', 'g5');
update public.torrelume_bot_nonces set expires_at = now() - interval '1 second' where grant_id = :'g5';
select is(pg_temp.tap(pg_temp.nonce('g5', 'a30')) ->> 'reason', 'nonce_expired', 'an expired button is refused');
select is((select status::text from public.mail_grants where id = :'g5'), 'pending', 'nothing was decided');
select pg_temp.clear();

-- A lapsed request: the core lapses it, like the app.
select pg_temp.req('headers', 30) as g6 \gset
select pg_temp.issue(:'g6', 'g6');
update public.mail_grants set requested_at = now() - interval '20 minutes', pending_until = now() - interval '5 minutes'
 where id = :'g6';
update public.torrelume_bot_nonces set expires_at = now() + interval '1 minute' where grant_id = :'g6';
select is(pg_temp.tap(pg_temp.nonce('g6', 'a30')) ->> 'reason', 'pending_expired', 'a lapsed request is refused');
select is((select closed_reason from public.mail_grants where id = :'g6'), 'pending_expired', 'and marked lapsed');
select is(pg_temp.issue(:'g6', 'g6b') ->> 'reason', 'not_pending', 'no buttons for a request that is not waiting');

select * from finish();
rollback;
