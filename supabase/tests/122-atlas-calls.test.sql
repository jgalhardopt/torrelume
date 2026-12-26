-- 122 — "Call Atlas" (ADR-0029 D4–D6, migrations 122–123): the call tables are admin read-only (anon
-- holds nothing, a non-admin sees nothing, writes are the service role's); a confirm id is stored
-- hashed, bound to one call, one tool and the exact arguments, valid 60 s and spent by its first
-- presentation; it confirms only when the route classified the owner's turn as affirmed (and, for a
-- decision when required, the "Confirm" tap nonce came back); a decision by voice (mail request or an
-- approval) is recorded with decided_via voice only through its wrapper, behind a confirm spent ok in
-- the same transaction, and is refused anywhere else; a call's ledger row is written once on the voice
-- meter, which carries € and is never a mandate's. ADR-0029 A1: with the tap required the consumed tap
-- nonce alone decides (decisions only); mail read aloud is stored only as a marker; "Stop everything"
-- ends open calls, stops hand-offs and refuses new calls; the owner alone may delete a call, audited.
begin;
set local search_path = tests, public, extensions;
select plan(131);

select tests.make_user('call-admin@test.local', true) as admin_id \gset
select tests.make_user('call-viewer@test.local', false) as viewer_id \gset

insert into public.agents (slug, name, kind, hermes_profile) values ('atlas', 'Atlas', 'ai', 'atlas')
on conflict (slug) do nothing;
select id as atlas_agent from public.agents where slug = 'atlas' \gset
-- A database in use may have its kill switch on, which suspends Atlas's global key and so stops voice;
-- start from a running state, inside this transaction.
select tests.value_as('authenticated', $$select public.global_keys_resume('teste 122: setup')::text$$, tests.claims(:'admin_id'));

create function pg_temp.svc(p_sql text) returns jsonb language sql as $$
  select tests.value_as('service_role', p_sql)::jsonb;
$$;
create function pg_temp.cid(p_tag text) returns text language sql as $$
  select rpad('cid' || p_tag, 43, 'x');
$$;
create function pg_temp.new_call() returns uuid language sql as $$
  insert into public.atlas_calls (model, max_seconds, limits)
  values ('gemini-4-live', 1800, '{"call_minutes":30,"day_minutes":120,"month_eur":30}')
  returning id;
$$;
-- The "Confirm" tap nonce of a decision's read-back.
create function pg_temp.uid(p_tag text) returns text language sql as $$
  select rpad('tap' || p_tag, 43, 'y');
$$;
-- The relay's monotonic turn counter: every issue and every answer takes the next value,
-- so by default an answer is a later turn than its read-back and than any earlier answer.
create temp sequence turnseq;
create function pg_temp.issue(p_call uuid, p_tag text, p_tool text, p_args jsonb, p_require_tap boolean default false)
returns jsonb language sql as $$
  select pg_temp.svc(format('select public.atlas_call_confirm_issue(%L, %L, %L, %L::jsonb, %L, %L, %L, %L)::text',
                            p_call, pg_temp.cid(p_tag), p_tool, p_args, 'Confirmas?',
                            case when p_tool like 'decidir_%' then pg_temp.uid(p_tag) end, p_require_tap,
                            nextval('turnseq')));
$$;
-- p_affirmed is what the route's classifier (src/lib/voice/affirm.ts) said about p_turn.
-- p_heard: the route's classification that the model said the read-back; p_seq: the answer's turn.
create function pg_temp.spend(p_call uuid, p_cid text, p_tool text, p_args jsonb, p_turn text,
                              p_affirmed boolean default true, p_nonce text default null,
                              p_heard boolean default true, p_seq bigint default null)
returns jsonb language sql as $$
  select pg_temp.svc(format('select public.atlas_call_confirm_spend(%L, %L, %L, %L::jsonb, %L, %L, %L, %L, %L)::text',
                            p_call, p_cid, p_tool, p_args, p_turn, p_affirmed, p_nonce, p_heard,
                            coalesce(p_seq, nextval('turnseq'))));
$$;
create function pg_temp.decide(p_fn text, p_call uuid, p_tag text, p_args jsonb, p_turn text,
                               p_affirmed boolean default true, p_nonce text default null,
                               p_heard boolean default true, p_seq bigint default null)
returns jsonb language sql as $$
  select pg_temp.svc(format('select public.%I(%L, %L, %L::jsonb, %L, %L, %L, %L, %L)::text',
                            p_fn, p_call, pg_temp.cid(p_tag), p_args, p_turn, p_affirmed, p_nonce, p_heard,
                            coalesce(p_seq, nextval('turnseq'))));
$$;
create function pg_temp.end_call(p_call uuid) returns void language sql as $$
  update public.atlas_calls set ended_at = now(), end_reason = 'hangup', seconds = 300 where id = p_call;
$$;

select pg_temp.new_call() as c1 \gset
select pg_temp.new_call() as c2 \gset

-- 1. enum values (122) -----------------------------------------------------------------------------------------
select ok('voice' = any (enum_range(null::public.usage_meter)::text[]), 'usage_meter has voice');
select ok('atlas_call' = any (enum_range(null::public.usage_source)::text[]), 'usage_source has atlas_call');
select ok('voice' = any (enum_range(null::public.decided_via)::text[]), 'decided_via has voice');
select ok('voice' = any (enum_range(null::public.mail_grant_decided_via)::text[]), 'mail_grant_decided_via has voice');

-- 2. shape and privileges ---------------------------------------------------------------------------------------
select ok((select bool_and(relrowsecurity) from pg_class
            where oid in ('public.atlas_calls'::regclass, 'public.atlas_call_confirms'::regclass,
                          'public.atlas_call_handoffs'::regclass)), 'RLS is on for the three tables');
select is((select string_agg(r || ':' || t || ':' || p, ',' order by r collate "C", t collate "C", p collate "C")
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.atlas_calls', 'public.atlas_call_confirms', 'public.atlas_call_handoffs']) t,
                  unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
            where has_table_privilege(r, t, p)),
          'authenticated:public.atlas_call_confirms:SELECT,authenticated:public.atlas_call_handoffs:SELECT,'
          'authenticated:public.atlas_calls:DELETE,authenticated:public.atlas_calls:SELECT,'
          'service_role:public.atlas_call_confirms:SELECT,'
          'service_role:public.atlas_call_handoffs:INSERT,service_role:public.atlas_call_handoffs:SELECT,'
          'service_role:public.atlas_call_handoffs:UPDATE,service_role:public.atlas_calls:INSERT,'
          'service_role:public.atlas_calls:SELECT,service_role:public.atlas_calls:UPDATE',
          'anon nothing; authenticated reads (and deletes calls, admin only by RLS); service_role writes calls and hand-offs, only reads confirms, deletes nothing');
select is((select count(*)::int from pg_policies
            where schemaname = 'public'
              and tablename in ('atlas_calls', 'atlas_call_confirms', 'atlas_call_handoffs')
              and policyname = 'admin_read' and cmd = 'SELECT' and roles = '{authenticated}'),
          3, 'one admin_read SELECT policy per table');
select is((select string_agg(tablename || ':' || policyname || ':' || cmd, ',' order by tablename collate "C", policyname collate "C")
             from pg_policies
            where schemaname = 'public' and tablename in ('atlas_calls', 'atlas_call_confirms', 'atlas_call_handoffs')),
          'atlas_call_confirms:admin_read:SELECT,atlas_call_handoffs:admin_read:SELECT,'
          'atlas_calls:admin_delete:DELETE,atlas_calls:admin_read:SELECT',
          'and one admin_delete on calls; nothing else writes');
select ok(not has_sequence_privilege('authenticated', 'public.atlas_call_confirms_id_seq', 'USAGE,SELECT,UPDATE')
          and not has_sequence_privilege('service_role', 'public.atlas_call_confirms_id_seq', 'USAGE,SELECT,UPDATE'),
          'nobody but the functions uses the confirms sequence');
select is((select string_agg(r || ':' || f, ',' order by r collate "C", f collate "C")
             from unnest(array['public', 'anon', 'authenticated', 'service_role']) r,
                  unnest(array['public.atlas_call_args_sha256(text,jsonb)',
                               'public.atlas_call_confirm_held(text,text,text)',
                               'public.atlas_call_confirm_issue(uuid,text,text,jsonb,text,text,boolean,integer)',
                               'public.atlas_call_confirm_spend(uuid,text,text,jsonb,text,boolean,text,boolean,integer)',
                               'public.mail_grant_voice_decide(uuid,text,jsonb,text,boolean,text,boolean,integer)',
                               'public.approval_voice_decide(uuid,text,jsonb,text,boolean,text,boolean,integer)',
                               'public.atlas_call_record_usage(uuid)',
                               'public.atlas_call_is_mail_marker(text)',
                               'public.atlas_call_transcript_redacted(jsonb)',
                               'public.atlas_call_voice_stopped()',
                               'public.atlas_calls_audit_delete()',
                               'public.atlas_calls_refuse_when_stopped()',
                               'public.api_keys_stop_atlas_calls()',
                               'public.mail_grant_decide_core(uuid,boolean,integer,public.mail_grant_scope,public.mail_grant_decided_via)',
                               'public.decide_approval(uuid,public.approval_decision,text,public.decided_via,timestamptz,text,jsonb)']) f
            where has_function_privilege(r, f, 'EXECUTE')),
          'service_role:public.approval_voice_decide(uuid,text,jsonb,text,boolean,text,boolean,integer),'
          'service_role:public.atlas_call_confirm_issue(uuid,text,text,jsonb,text,text,boolean,integer),'
          'service_role:public.atlas_call_confirm_spend(uuid,text,text,jsonb,text,boolean,text,boolean,integer),'
          'service_role:public.atlas_call_is_mail_marker(text),'
          'service_role:public.atlas_call_record_usage(uuid),'
          'service_role:public.atlas_call_transcript_redacted(jsonb),'
          'service_role:public.atlas_call_voice_stopped(),'
          'service_role:public.decide_approval(uuid,public.approval_decision,text,public.decided_via,timestamptz,text,jsonb),'
          'service_role:public.mail_grant_voice_decide(uuid,text,jsonb,text,boolean,text,boolean,integer)',
          'six functions, the two marker checks (CHECK runs as the writer) and decide_approval (unchanged) for service_role; helpers, triggers and the core for nobody');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc
            where oid in ('public.atlas_call_confirm_issue(uuid,text,text,jsonb,text,text,boolean,integer)'::regprocedure,
                          'public.atlas_call_confirm_spend(uuid,text,text,jsonb,text,boolean,text,boolean,integer)'::regprocedure,
                          'public.mail_grant_voice_decide(uuid,text,jsonb,text,boolean,text,boolean,integer)'::regprocedure,
                          'public.approval_voice_decide(uuid,text,jsonb,text,boolean,text,boolean,integer)'::regprocedure,
                          'public.atlas_call_record_usage(uuid)'::regprocedure,
                          'public.atlas_call_voice_stopped()'::regprocedure,
                          'public.atlas_calls_audit_delete()'::regprocedure,
                          'public.atlas_calls_refuse_when_stopped()'::regprocedure,
                          'public.api_keys_stop_atlas_calls()'::regprocedure,
                          'public.mail_grant_decide_core(uuid,boolean,integer,public.mail_grant_scope,public.mail_grant_decided_via)'::regprocedure)),
          'security definer with an empty search_path');
select ok(not exists (select 1 from pg_publication_tables
                       where pubname = 'supabase_realtime'
                         and tablename in ('atlas_calls', 'atlas_call_confirms', 'atlas_call_handoffs')),
          'not published to Realtime');

-- 3. who sees and writes ------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', 'select count(*) from public.atlas_calls'), '42501', 'anon cannot read calls');
select is(tests.value_as('authenticated', 'select count(*) from public.atlas_calls', tests.claims(:'viewer_id')),
          '0', 'a non-admin sees no call');
select is(tests.value_as('authenticated',
            format('select count(*) from public.atlas_calls where id in (%L, %L)', :'c1', :'c2'),
            tests.claims(:'admin_id')),
          '2', 'the admin reads the calls');
select is(tests.sqlstate_as('authenticated',
            $$insert into public.atlas_calls (model, max_seconds) values ('gemini-4-live', 600)$$,
            tests.claims(:'admin_id')),
          '42501', 'not even the admin session writes a call (the routes do, with the service role)');
select is(tests.sqlstate_as('authenticated',
            format($$update public.atlas_calls set summary_md = 'x' where id = %L$$, :'c1'),
            tests.claims(:'admin_id')),
          '42501', 'nor changes one');
select is(tests.sqlstate_as('service_role',
            $$insert into public.atlas_calls (model, max_seconds) values ('gemini-4-live', 600)$$),
          '00000', 'the service role opens a call');
select is(tests.sqlstate_as('service_role', format('delete from public.atlas_calls where id = %L', :'c2')),
          '42501', 'and deletes none');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_confirms (call_id, confirm_hash, tool, args, args_sha256, readback, expires_at)
                     values (%L, repeat('a', 64), 'criar_tarefa', '{}', repeat('b', 64), 'x', now() + interval '30 seconds')$$, :'c1')),
          '42501', 'the service role writes no confirm directly (only through the functions)');

-- 4. checks ----------------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role',
            format('update public.atlas_calls set ended_at = now() where id = %L', :'c1')),
          '23514', 'an end needs its reason and seconds');
select is(tests.sqlstate_as('service_role',
            format('update public.atlas_calls set cost_eur = 0.1 where id = %L', :'c1')),
          '23514', 'usage only on an ended call');
select is(tests.sqlstate_as('service_role',
            $$insert into public.atlas_calls (model, max_seconds) values ('gemini-4-live', 30)$$),
          '23514', 'a call may last 60–7200 s');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args) values (%L, 'perguntar', 'x', '{}')$$, :'c1')),
          '23514', 'a perguntar hand-off needs its spent confirm');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args, status) values (%L, 'ler_correio', 'x', '{}', 'done')$$, :'c1')),
          '23514', 'a finished hand-off has finished_at');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args) values (%L, 'ler_correio', 'Lê os cabeçalhos', '{}')$$, :'c1')),
          '00000', 'a ler_correio hand-off is not gated');
select throws_ok(
  format($$insert into public.atlas_call_confirms (call_id, confirm_hash, tool, args, args_sha256, readback, expires_at)
           values (%L, repeat('c', 64), 'criar_tarefa', '{}', repeat('d', 64), 'x', now() + interval '2 minutes')$$, :'c1'),
  '23514', null, 'a confirm lives 60 s at most');
select throws_ok(
  format($$insert into public.atlas_call_confirms (call_id, confirm_hash, tool, args, args_sha256, readback, ui_nonce_hash, expires_at)
           values (%L, repeat('e', 64), 'criar_tarefa', '{}', repeat('d', 64), 'x', repeat('f', 64), now() + interval '30 seconds')$$, :'c1'),
  '23514', null, 'only decisions carry a tap nonce (writes and hand-offs always need the spoken yes)');

-- A1 (1): mail read aloud is stored only as a marker.
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args, status, finished_at, result_md)
                     values (%L, 'ler_correio', 'x', '{}', 'done', now(), 'Bom dia Alex, segue a fatura de novembro.')$$, :'c1')),
          '23514', 'a ler_correio result that is mail text is refused');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args, status, finished_at, result_md)
                     values (%L, 'ler_correio', 'x', '{}', 'done', now(), '[Atlas leu 2 emails — Contabilista: «Fatura»; Tom — texto não guardado]')$$, :'c1')),
          '00000', 'its marker (sender and subject) is stored');
select is(tests.sqlstate_as('service_role',
            format($$update public.atlas_calls set transcript = %L::jsonb where id = %L$$,
                   jsonb_build_array(jsonb_build_object('seq', 1, 'role', 'atlas', 'at', now(),
                     'text', 'Bom dia Alex, segue a fatura.', 'handoff_id', gen_random_uuid())), :'c1')),
          '23514', 'a transcript turn that spoke a hand-off must be redacted');
select is(tests.sqlstate_as('service_role',
            format($$update public.atlas_calls set transcript = %L::jsonb where id = %L$$,
                   jsonb_build_array(
                     jsonb_build_object('seq', 1, 'role', 'user', 'at', now(), 'text', 'Lê o correio.'),
                     jsonb_build_object('seq', 2, 'role', 'atlas', 'at', now(), 'redacted', true,
                       'text', '[Atlas leu 1 email — texto não guardado]', 'handoff_id', gen_random_uuid())), :'c1')),
          '00000', 'the redacted turn and ordinary turns are stored');
-- The marker is the whole string: nothing may follow it, and it is short.
select is(tests.sqlstate_as('service_role',
            format($$update public.atlas_calls set transcript = %L::jsonb where id = %L$$,
                   jsonb_build_array(jsonb_build_object('seq', 1, 'role', 'atlas', 'at', now(), 'redacted', true,
                     'text', '[Atlas leu 1 email — texto não guardado] Bom dia Alex, segue a fatura de novembro.',
                     'handoff_id', gen_random_uuid())), :'c1')),
          '23514', 'a tagged turn with text appended after the marker is refused');
select is(tests.sqlstate_as('service_role',
            format($$update public.atlas_calls set transcript = %L::jsonb where id = %L$$,
                   jsonb_build_array(jsonb_build_object('seq', 1, 'role', 'atlas', 'at', now(),
                     'text', '[Atlas leu 1 email — texto não guardado]', 'handoff_id', gen_random_uuid())), :'c1')),
          '23514', 'a tagged turn without redacted: true is refused');
select is(tests.sqlstate_as('service_role',
            format($$update public.atlas_calls set transcript = %L::jsonb where id = %L$$,
                   jsonb_build_array(jsonb_build_object('seq', 1, 'role', 'atlas', 'at', now(), 'redacted', true,
                     'text', '[Atlas leu 13 emails — ' || array_to_string(array_fill(repeat('a', 80), array[13]), '; ')
                             || ' — texto não guardado]',
                     'handoff_id', gen_random_uuid())), :'c1')),
          '23514', 'an over-length marker (> 1000 characters) is refused');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args, status, finished_at, result_md)
                     values (%L, 'ler_correio', 'x', '{}', 'done', now(),
                             '[Atlas leu 1 email — Tom: «Obra» — texto não guardado] Olá Alex, a obra começa segunda.')$$, :'c1')),
          '23514', 'a ler_correio result with text appended after the marker is refused');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_handoffs (call_id, kind, request, args, status, finished_at, result_md)
                     values (%L, 'ler_correio', 'x', '{}', 'done', now(),
                             '[Atlas leu 1 email — Tom: «' || repeat('corpo ', 30) || '» — texto não guardado]')$$, :'c1')),
          '23514', 'a subject longer than 120 characters (a body in disguise) is refused');

-- 5. the gate: issue ---------------------------------------------------------------------------------------------------
select is(pg_temp.issue(:'c1', 'a', 'criar_tarefa', '{"titulo":"Comprar pão","projeto":"villa-aurora"}') ->> 'ok',
          'true', 'a read-back gets a confirm id');
select ok((select confirm_hash = encode(extensions.digest(pg_temp.cid('a'), 'sha256'), 'hex')
                  and args_sha256 = public.atlas_call_args_sha256('criar_tarefa', args)
                  and expires_at = created_at + interval '60 seconds' and used_at is null
             from public.atlas_call_confirms where call_id = :'c1' and tool = 'criar_tarefa'),
          'only the hash is stored, bound to the arguments, for 60 s');
select is(pg_temp.svc(format('select public.atlas_call_confirm_issue(%L, %L, %L, %L::jsonb, %L, null, false, null)::text',
            :'c1', pg_temp.cid('blank'), 'criar_tarefa', '{}', '  ')) ->> 'reason',
          'invalid_request', 'a read-back is never empty');
select is(pg_temp.issue(gen_random_uuid(), 'nocall', 'criar_tarefa', '{}') ->> 'reason', 'not_found',
          'an unknown call gets no confirm');
select is(pg_temp.issue(:'c1', 'a', 'criar_tarefa', '{}') ->> 'reason', 'invalid_request',
          'a confirm id is never issued twice');
select is(tests.sqlstate_as('authenticated',
            format('select public.atlas_call_confirm_issue(%L, %L, %L, %L::jsonb, %L, null, false, null)', :'c1',
                   pg_temp.cid('adm'), 'criar_tarefa', '{}', 'x'),
            tests.claims(:'admin_id')),
          '42501', 'the admin session cannot issue one');

-- 6. the gate: spend -------------------------------------------------------------------------------------------------
select is(pg_temp.spend(:'c1', null, 'criar_tarefa', '{}', 'sim') ->> 'reason', 'confirm_required',
          'no confirm id: nothing runs');
select is(pg_temp.spend(:'c1', 'short', 'criar_tarefa', '{}', 'sim') ->> 'reason', 'confirm_invalid',
          'a malformed id is refused');
select is(pg_temp.spend(:'c1', pg_temp.cid('nope'), 'criar_tarefa', '{}', 'sim') ->> 'reason', 'confirm_invalid',
          'an unknown id is refused');
select is(pg_temp.spend(:'c1', encode(extensions.digest(pg_temp.cid('a'), 'sha256'), 'hex'), 'criar_tarefa',
                        '{"titulo":"Comprar pão","projeto":"villa-aurora"}', 'sim') ->> 'reason',
          'confirm_invalid', 'the stored hash itself is not an id');
select is(pg_temp.spend(:'c2', pg_temp.cid('a'), 'criar_tarefa',
                        '{"titulo":"Comprar pão","projeto":"villa-aurora"}', 'sim') ->> 'reason',
          'confirm_invalid', 'another call''s id is refused');
select is((select count(*)::int from public.atlas_call_confirms where call_id = :'c1' and used_at is null), 1,
          'and the refusals above spent nothing');
select is(pg_temp.spend(:'c1', pg_temp.cid('a'), 'criar_tarefa',
                        '{"projeto":"villa-aurora",   "titulo":"Comprar pão"}', '  Sim, cria.  ') ->> 'ok',
          'true', 'the same arguments in another key order and spacing: confirmed');
select ok((select outcome = 'ok' and used_at is not null and user_turn = 'Sim, cria.'
             from public.atlas_call_confirms where confirm_hash = tests.sha256(pg_temp.cid('a'))),
          'spent, with the text of the owner''s turn');
select is(pg_temp.spend(:'c1', pg_temp.cid('a'), 'criar_tarefa',
                        '{"titulo":"Comprar pão","projeto":"villa-aurora"}', 'sim') ->> 'reason',
          'confirm_used', 'a second use is refused');

select pg_temp.issue(:'c1', 'b', 'criar_tarefa', '{"titulo":"Comprar pão"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('b'), 'criar_tarefa', '{"titulo":"Comprar vinho"}', 'sim') ->> 'reason',
          'confirm_mismatch', 'changed arguments are refused');
select is(pg_temp.spend(:'c1', pg_temp.cid('b'), 'criar_tarefa', '{"titulo":"Comprar pão"}', 'sim') ->> 'reason',
          'confirm_used', 'and the refused attempt spent the id (read back again)');

select pg_temp.issue(:'c1', 'c', 'criar_tarefa', '{"titulo":"Comprar pão"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('c'), 'adiar_tarefa', '{"titulo":"Comprar pão"}', 'sim') ->> 'reason',
          'confirm_mismatch', 'another tool with the same arguments is refused');

select pg_temp.issue(:'c1', 'd', 'criar_tarefa', '{"titulo":"Comprar pão"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('d'), 'criar_tarefa', '{"titulo":"Comprar pão"}', '   ') ->> 'reason',
          'no_user_turn', 'no user turn after the read-back: refused');

select pg_temp.issue(:'c1', 'h', 'criar_tarefa', '{"titulo":"Comprar pão"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('h'), 'criar_tarefa', '{"titulo":"Comprar pão"}', 'Não.', false) ->> 'reason',
          'not_affirmed', 'a turn the route did not classify as affirmed: refused');
select is(pg_temp.spend(:'c1', pg_temp.cid('h'), 'criar_tarefa', '{"titulo":"Comprar pão"}', 'sim') ->> 'reason',
          'confirm_used', 'and a "yes" after it cannot reuse the id');

select pg_temp.issue(:'c1', 'e', 'criar_tarefa', '{"titulo":"Comprar pão"}');
update public.atlas_call_confirms set created_at = now() - interval '90 seconds', expires_at = now() - interval '30 seconds'
 where confirm_hash = tests.sha256(pg_temp.cid('e'));
select is(pg_temp.spend(:'c1', pg_temp.cid('e'), 'criar_tarefa', '{"titulo":"Comprar pão"}', 'sim') ->> 'reason',
          'confirm_expired', 'past 60 s: refused');

select pg_temp.issue(:'c2', 'f', 'criar_tarefa', '{"titulo":"Comprar pão"}');
select pg_temp.end_call(:'c2');
select is(pg_temp.spend(:'c2', pg_temp.cid('f'), 'criar_tarefa', '{"titulo":"Comprar pão"}', 'sim') ->> 'reason',
          'call_ended', 'after hang-up nothing confirms');
select is(pg_temp.issue(:'c2', 'g', 'criar_tarefa', '{}') ->> 'reason', 'call_ended',
          'and nothing is read back');
select is((select string_agg(outcome, ',' order by id) from public.atlas_call_confirms
            where confirm_hash in (select tests.sha256(pg_temp.cid(x)) from unnest(array['a', 'b', 'c', 'd', 'e', 'f']) x)),
          'ok,confirm_mismatch,confirm_mismatch,no_user_turn,confirm_expired,call_ended',
          'every presentation is recorded with its outcome');

-- 6b. one open confirm per call (ADR-0029 D4) ----------------------------------------------------------------
select pg_temp.new_call() as c4 \gset
select pg_temp.issue(:'c4', 'o1', 'criar_tarefa', '{"titulo":"Outra chamada"}');
select pg_temp.issue(:'c1', 's1', 'criar_tarefa', '{"titulo":"Primeira"}');
select pg_temp.issue(:'c1', 's2', 'comentar_tarefa', '{"nota":"Segunda"}');
select ok((select outcome = 'superseded' and used_at is not null and not affirmed
             from public.atlas_call_confirms where confirm_hash = tests.sha256(pg_temp.cid('s1'))),
          'a newer read-back voids the older unspent confirm of the call');
select is(pg_temp.spend(:'c1', pg_temp.cid('s1'), 'criar_tarefa', '{"titulo":"Primeira"}', 'sim') ->> 'reason',
          'confirm_invalid', 'the voided confirm cannot be spent, not even with an affirmed yes');
select is(pg_temp.spend(:'c1', pg_temp.cid('s2'), 'comentar_tarefa', '{"nota":"Segunda"}', 'sim') ->> 'ok',
          'true', 'only the newest read-back confirms');
select ok((select used_at is null from public.atlas_call_confirms where confirm_hash = tests.sha256(pg_temp.cid('o1'))),
          'another call''s open confirm is untouched');
select pg_temp.issue(:'c1', 's3', 'criar_tarefa', '{"titulo":"Terceira"}');
select pg_temp.issue(:'c1', 's3', 'criar_tarefa', '{"titulo":"Repetida"}');
select ok((select used_at is null from public.atlas_call_confirms where confirm_hash = tests.sha256(pg_temp.cid('s3'))),
          'a refused issue (an id issued twice) voids nothing');
select ok((select indisunique and pg_get_expr(indpred, indrelid) = '(used_at IS NULL)'
             from pg_index where indexrelid = 'public.atlas_call_confirms_one_open'::regclass),
          'a partial unique index allows one open confirm per call');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.atlas_call_confirms (call_id, confirm_hash, tool, args, args_sha256, readback, expires_at)
                     values (%L, repeat('a', 64), 'criar_tarefa', '{}', repeat('b', 64), 'x', now() + interval '30 seconds')$$, :'c1')),
          '42501', 'nobody but the functions writes a confirm');
select throws_ok(format($$insert into public.atlas_call_confirms (call_id, confirm_hash, tool, args, args_sha256, readback, expires_at)
                          values (%L, repeat('a', 64), 'criar_tarefa', '{}', repeat('b', 64), 'x', now() + interval '30 seconds')$$, :'c1'),
                 '23505', null, 'a second open confirm for the call is refused by the index');
select is((select count(*)::int from public.atlas_call_confirms where call_id = :'c1' and used_at is null), 1,
          'the open confirm (s3) is still the only one, intact');
select pg_temp.end_call(:'c4');

-- 6c. the "yes" is bound to what was spoken ------------------------------------------------------------------
select pg_temp.issue(:'c1', 'r1', 'criar_tarefa', '{"titulo":"Ouvida"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('r1'), 'criar_tarefa', '{"titulo":"Ouvida"}', 'sim', true, null, false) ->> 'reason',
          'readback_mismatch', 'an answer to a read-back the model did not say is refused');
select pg_temp.issue(:'c1', 'r2', 'criar_tarefa', '{"titulo":"Ouvida"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('r2'), 'criar_tarefa', '{"titulo":"Ouvida"}', 'sim', true, null, true, 0) ->> 'reason',
          'stale_turn', 'a turn from before the read-back is refused');
select pg_temp.issue(:'c1', 'r3', 'criar_tarefa', '{"titulo":"Ouvida"}');
select is(pg_temp.svc(format('select public.atlas_call_confirm_spend(%L, %L, %L, %L::jsonb, %L, true, null, true, null)::text',
            :'c1', pg_temp.cid('r3'), 'criar_tarefa', '{"titulo":"Ouvida"}', 'sim')) ->> 'reason',
          'stale_turn', 'no turn counter: refused (fail closed)');
select pg_temp.issue(:'c1', 'r4', 'criar_tarefa', '{"titulo":"Ouvida"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('r4'), 'criar_tarefa', '{"titulo":"Ouvida"}', 'sim') ->> 'ok',
          'true', 'heard, a later turn, affirmed: confirmed');
select ok((select user_turn_seq > issue_turn_seq and heard from public.atlas_call_confirms
            where confirm_hash = tests.sha256(pg_temp.cid('r4'))), 'the answer''s turn is stored at spend');
select pg_temp.issue(:'c1', 'r5', 'criar_tarefa', '{"titulo":"Ouvida"}');
select is(pg_temp.spend(:'c1', pg_temp.cid('r5'), 'criar_tarefa', '{"titulo":"Ouvida"}', 'sim', true, null, true,
            (select max(user_turn_seq) from public.atlas_call_confirms where call_id = :'c1')) ->> 'reason',
          'stale_turn', 'a turn already presented in the call cannot answer again');
select throws_ok(format($$update public.atlas_call_confirms set outcome = 'ok', heard = false
                          where confirm_hash = %L$$, tests.sha256(pg_temp.cid('r5'))),
                 '23514', null, 'ok without the heard read-back breaks the table''s consent check');

-- 7. a mail-window request decided by voice -----------------------------------------------------------------------------
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('atlas-122', tests.sha256('gsk_callatlas'), 'gsk_call', '{agent:read,mail:read}', :'atlas_agent');
insert into public.mail_accounts (label, email, imap_host, smtp_host, username)
values ('Gmail 122', 'g121@example.test', 'imap.example.test', 'smtp.example.test', 'g121@example.test')
returning id as acc \gset
select tests.value_as('authenticated', format($$select public.mail_account_set_atlas_access(%L, true)::text$$, :'acc'),
                      tests.claims(:'admin_id'));
select (pg_temp.svc(format(
  'select public.mail_grant_request(%L, %L::uuid[], %L::public.mail_grant_scope, %s, %L)::text',
  tests.sha256('gsk_callatlas'), array[:'acc'::uuid], 'headers', 30, 'test 122')) ->> 'grant_id') as g1 \gset

select pg_temp.issue(:'c1', 'm1', 'decidir_pedido_correio',
                     jsonb_build_object('pedido_id', :'g1', 'decisao', 'permitir', 'minutos', 20));
select is(pg_temp.decide('mail_grant_voice_decide', :'c1', 'm1',
            jsonb_build_object('pedido_id', :'g1', 'decisao', 'permitir', 'minutos', 60), 'sim') ->> 'reason',
          'confirm_mismatch', 'a voice decision for other minutes than were read back is refused');
select pg_temp.issue(:'c1', 'm5', 'decidir_pedido_correio',
                     jsonb_build_object('pedido_id', :'g1', 'decisao', 'permitir', 'minutos', 20));
select is(pg_temp.decide('mail_grant_voice_decide', :'c1', 'm5',
            jsonb_build_object('pedido_id', :'g1', 'decisao', 'permitir', 'minutos', 20), 'Sim, não, espera.', false)
            ->> 'reason',
          'not_affirmed', 'a turn the route did not classify as affirmed decides nothing');
select is((select status::text from public.mail_grants where id = :'g1'), 'pending', 'and the request still waits');
select is(public.mail_grant_decide_core(:'g1', true, null, null, 'voice') ->> 'reason',
          'voice_unconfirmed', 'the core refuses voice without a confirm held by its wrapper');

select pg_temp.issue(:'c1', 'm2', 'decidir_pedido_correio',
                     jsonb_build_object('pedido_id', :'g1', 'decisao', 'permitir', 'minutos', 20));
select pg_temp.decide('mail_grant_voice_decide', :'c1', 'm2',
         jsonb_build_object('decisao', 'permitir', 'minutos', 20, 'pedido_id', :'g1'), 'Sim, podes.') as v1 \gset
select is((:'v1'::jsonb) ->> 'status', 'open', 'allow 20 min by voice, affirmed, opens the window');
select ok((select decided_via = 'voice' and scope = 'headers' and minutes = 20
             from public.mail_grants where id = :'g1'), 'recorded as decided by voice, as read back');
select is((select metadata ->> 'via' from public.audit_log where resource = 'mail_grant:' || :'g1'
              and action = 'mail.grant_decide' and outcome = 'allowed'), 'voice', 'audited as the owner''s, by voice');
select is(pg_temp.decide('mail_grant_voice_decide', :'c1', 'm2',
            jsonb_build_object('pedido_id', :'g1', 'decisao', 'permitir', 'minutos', 20), 'sim') ->> 'reason',
          'confirm_used', 'the same confirm again: used');
select ok((select count(*) >= 3 from public.audit_log where action = 'mail.grant_decide' and outcome = 'refused'
              and metadata ->> 'via' = 'voice' and metadata ->> 'call_id' = :'c1'),
          'refused voice decisions are audited with the call id');

select pg_temp.issue(:'c1', 'm3', 'criar_tarefa', jsonb_build_object('pedido_id', :'g1', 'decisao', 'recusar'));
select is(pg_temp.decide('mail_grant_voice_decide', :'c1', 'm3',
            jsonb_build_object('pedido_id', :'g1', 'decisao', 'recusar'), 'sim') ->> 'reason',
          'confirm_mismatch', 'a confirm read back for another tool decides nothing');

select pg_temp.issue(:'c1', 'm4', 'decidir_pedido_correio', '{"pedido_id":"x","decisao":"talvez"}');
select is(pg_temp.decide('mail_grant_voice_decide', :'c1', 'm4', '{"pedido_id":"x","decisao":"talvez"}', 'sim')
            ->> 'reason',
          'args_invalid', 'malformed arguments decide nothing');

-- 8. an approval decided by voice (approval_voice_decide; decide_approval guarded) ---------------------------
insert into public.tasks (title, is_ai_blocker, status) values ('Aprovar orçamento', true, 'blocked')
returning id as t1 \gset
insert into public.approvals (task_id, question) values (:'t1', 'Aprovo o orçamento?') returning id as a1 \gset
insert into public.tasks (title, is_ai_blocker, status) values ('Aprovar obra', true, 'blocked')
returning id as t2 \gset
insert into public.approvals (task_id, question) values (:'t2', 'Aprovo a obra?') returning id as a2 \gset
insert into public.tasks (title, is_ai_blocker, status) values ('Aprovar compra', true, 'blocked')
returning id as t3 \gset
insert into public.approvals (task_id, question) values (:'t3', 'Aprovo a compra?') returning id as a3 \gset

select is(tests.sqlstate_as('service_role',
            format($$select public.decide_approval(%L, 'approved', null, 'voice', now(), 'admin', '{}')$$, :'a1')),
          '42501', 'decide_approval refuses voice without a confirm consumed, ok and affirmed');
select is(tests.sqlstate_as('service_role',
            format($$select public.decide_approval(%L, 'rejected', null, 'web', now(), 'admin', '{}')$$, :'a3')),
          '00000', 'and is unchanged for every other decided_via (the app''s web)');

select pg_temp.issue(:'c1', 'p1', 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'));
select is(pg_temp.decide('approval_voice_decide', :'c1', 'p1',
            jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'), 'Sim, mas não já.', false) ->> 'reason',
          'not_affirmed', 'a negation inside an affirmative turn (route: not affirmed) approves nothing');
select is((select decision::text from public.approvals where id = :'a1'), 'pending', 'the approval still waits');

-- The tap: required at issue (ATLAS_CALL_DECISIONS_REQUIRE_TAP = true).
select is(pg_temp.svc(format('select public.atlas_call_confirm_issue(%L, %L, %L, %L::jsonb, %L, null, true, null)::text',
            :'c1', pg_temp.cid('notap'), 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a1'), 'x'))
            ->> 'reason',
          'invalid_request', 'a required tap needs its nonce at issue');
select pg_temp.issue(:'c1', 'p2', 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'), true);
select is(pg_temp.decide('approval_voice_decide', :'c1', 'p2',
            jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'), 'sim') ->> 'reason',
          'tap_required', 'affirmed but not tapped: refused when the tap is required');
select pg_temp.issue(:'c1', 'p3', 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'), true);
select is(pg_temp.decide('approval_voice_decide', :'c1', 'p3',
            jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'), 'sim', true, pg_temp.uid('p2')) ->> 'reason',
          'ui_nonce_invalid', 'another read-back''s tap nonce is refused');
select pg_temp.issue(:'c1', 'p4', 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a1', 'decisao', 'approved'), true);
select is(pg_temp.decide('approval_voice_decide', :'c1', 'p4',
            jsonb_build_object('decisao', 'approved', 'aprovacao_id', :'a1'), 'Sim.', true, pg_temp.uid('p4')) ->> 'decided',
          'true', 'affirmed and tapped: approved by voice');
select ok((select a.decided_via = 'voice' and e.actor = 'admin' and e.payload ->> 'call_id' = :'c1'
                  and e.payload ->> 'user_turn' = 'Sim.' and e.payload ? 'confirm_ref'
             from public.approvals a join public.task_events e on e.task_id = a.task_id and e.type = 'approval.decided'
            where a.id = :'a1'), 'the approval says voice; its event is the owner''s and carries the call, confirm and turn');
select ok((select affirmed and tap_required and ui_confirmed and outcome = 'ok'
             from public.atlas_call_confirms where confirm_hash = tests.sha256(pg_temp.cid('p4'))),
          'the confirm row records affirmed and tapped');
select is(current_setting('torrelume.atlas_call_confirm', true), '', 'the wrapper lets go of its confirm');
-- A1 (5): with the tap required, the consumed tap nonce alone decides; no spoken yes is needed.
insert into public.tasks (title, is_ai_blocker, status) values ('Aprovar envio', true, 'blocked')
returning id as t4 \gset
insert into public.approvals (task_id, question) values (:'t4', 'Aprovo o envio?') returning id as a4 \gset
select pg_temp.issue(:'c1', 'p6', 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a4', 'decisao', 'rejected'), true);
select is(pg_temp.decide('approval_voice_decide', :'c1', 'p6',
            jsonb_build_object('aprovacao_id', :'a4', 'decisao', 'rejected'), null, false, pg_temp.uid('p6')) ->> 'decided',
          'true', 'tap required: the tap alone decides, with no spoken turn');
select is(pg_temp.svc(format('select public.atlas_call_confirm_issue(%L, %L, %L, %L::jsonb, %L, %L, false, null)::text',
            :'c1', pg_temp.cid('wtap'), 'criar_tarefa', '{"titulo":"x"}', 'x', pg_temp.uid('wtap'))) ->> 'reason',
          'invalid_request', 'a write is never issued a tap nonce');
select is(tests.sqlstate_as('service_role',
            format($$select public.decide_approval(%L, 'approved', null, 'voice', now(), 'admin', '{}')$$, :'a2')),
          '42501', 'a confirm held for one approval decides no other');
select pg_temp.issue(:'c1', 'p5', 'decidir_aprovacao', jsonb_build_object('aprovacao_id', :'a2', 'decisao', 'approved'));
select is(pg_temp.decide('approval_voice_decide', :'c1', 'p5',
            jsonb_build_object('aprovacao_id', :'a2', 'decisao', 'approved'), 'ok', true, pg_temp.uid('p5')) ->> 'decided',
          'true', 'with the tap not required, an optional tap nonce that matches is accepted');
select throws_ok(
  format($$update public.atlas_call_confirms set affirmed = false where confirm_hash = %L$$, tests.sha256(pg_temp.cid('p5'))),
  '23514', null, 'a confirm spent ok is always affirmed (table check)');

-- 8b. a non-admin sees no confirm and no hand-off -------------------------------------------------------------------------
select is(tests.value_as('authenticated', 'select count(*) from public.atlas_call_confirms', tests.claims(:'viewer_id')),
          '0', 'a non-admin sees no confirm');
select is(tests.value_as('authenticated', 'select count(*) from public.atlas_call_handoffs', tests.claims(:'viewer_id')),
          '0', 'nor a hand-off');
select ok(tests.value_as('authenticated', 'select count(*) from public.atlas_call_confirms', tests.claims(:'admin_id'))::int > 0
          and tests.value_as('authenticated', 'select count(*) from public.atlas_call_handoffs', tests.claims(:'admin_id'))::int > 0,
          'the admin sees both');

-- 9. the voice meter ---------------------------------------------------------------------------------------------------
select is(pg_temp.svc(format('select public.atlas_call_record_usage(%L)::text', :'c1')) ->> 'reason', 'not_ended',
          'no ledger row for a call still open');
select is(pg_temp.svc(format('select public.atlas_call_record_usage(%L)::text', :'c2')) ->> 'reason', 'no_usage',
          'nor for an ended call without usage');
update public.atlas_calls set input_tokens = 12000, output_tokens = 9000, cost_eur = 0.0812345 where id = :'c2';
select pg_temp.svc(format('select public.atlas_call_record_usage(%L)::text', :'c2')) as u1 \gset
select is((:'u1'::jsonb) ->> 'duplicate', 'false', 'the ended call gets its ledger row');
select is(pg_temp.svc(format('select public.atlas_call_record_usage(%L)::text', :'c2')) ->> 'ledger_id',
          (:'u1'::jsonb) ->> 'ledger_id', 'asked again (end and sweep): the same row, once');
select ok((select meter = 'voice' and source = 'atlas_call' and provider = 'gemini' and model = 'gemini-4-live'
                  and mandate_id is null and agent_id = :'atlas_agent' and cost_eur = 0.0812345
                  and input_tokens = 12000 and output_tokens = 9000 and external_id = :'c2'
             from public.usage_ledger where id = ((:'u1'::jsonb) ->> 'ledger_id')::bigint),
          'meter voice, source atlas_call, €, Atlas, no mandate, keyed by the call');
select throws_ok(
  $$insert into public.usage_ledger (meter, provider, cost_eur, source) values ('voice', 'gemini', 0.01, 'gateway')$$,
  '23514', null, 'only a call writes the voice meter');
select throws_ok(
  $$insert into public.usage_ledger (meter, provider, cost_eur, source) values ('subscription', 'anthropic', 0.01, 'otel')$$,
  '23514', null, 'the subscription meter still carries no €');
select is((select count(*)::int from pg_constraint
            where conname in ('mandates_meter_not_voice', 'mandate_templates_meter_not_voice') and contype = 'c'),
          2, 'mandates and templates can never be on the voice meter');

-- 10. the owner alone deletes a call (A1 (4)) ---------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', format('delete from public.atlas_calls where id = %L', :'c1')),
          '42501', 'anon cannot delete a call');
select is(tests.value_as('authenticated',
            format('with d as (delete from public.atlas_calls where id = %L returning 1) select count(*) from d', :'c1'),
            tests.claims(:'viewer_id')),
          '0', 'a non-admin deletes nothing');
select is(tests.sqlstate_as('service_role', format('delete from public.atlas_calls where id = %L', :'c1')),
          '42501', 'nor does the service role');
select is(tests.value_as('authenticated',
            format('with d as (delete from public.atlas_calls where id = %L returning 1) select count(*) from d', :'c1'),
            tests.claims(:'admin_id')),
          '0', 'not even the admin deletes an open call');
select pg_temp.end_call(:'c1');
select is(tests.value_as('authenticated',
            format('with d as (delete from public.atlas_calls where id = %L returning 1) select count(*) from d', :'c1'),
            tests.claims(:'admin_id')),
          '1', 'the admin deletes an ended call');
select is((select count(*)::int from public.atlas_call_confirms where call_id = :'c1')
          + (select count(*)::int from public.atlas_call_handoffs where call_id = :'c1'), 0,
          'its confirms and hand-offs go with it');
select is((select actor_kind::text from public.audit_log where action = 'atlas_call.delete' and resource = 'atlas_call:' || :'c1'),
          'owner', 'audited as the owner''s');
select tests.value_as('authenticated', format('delete from public.atlas_calls where id = %L', :'c2'), tests.claims(:'admin_id'));
select is((select count(*)::int from public.usage_ledger where source = 'atlas_call' and external_id = :'c2'), 1,
          'the spend outlives the deleted call');

-- 11. "Stop everything" reaches calls (A1 (2)) ---------------------------------------------------------------
select pg_temp.new_call() as c3 \gset
insert into public.atlas_call_handoffs (call_id, kind, request, args) values (:'c3', 'ler_correio', 'Lê os cabeçalhos', '{}')
returning id as h3 \gset
select is(pg_temp.svc('select to_jsonb(public.atlas_call_voice_stopped())::text')::text, 'false', 'voice runs before the switch');
select tests.value_as('authenticated', $$select public.kill_switch('teste 122')::text$$, tests.claims(:'admin_id'));
select ok((select end_reason = 'kill_switch' and ended_at is not null and seconds is not null
             from public.atlas_calls where id = :'c3'), 'the open call ends (kill_switch)');
select ok((select status = 'stopped' and error = 'kill_switch' and finished_at is not null
             from public.atlas_call_handoffs where id = :'h3'), 'its running hand-off is stopped');
select is(pg_temp.issue(:'c3', 'k1', 'criar_tarefa', '{}') ->> 'reason', 'call_ended',
          'the next /tool gets call_ended');
select is(pg_temp.svc('select to_jsonb(public.atlas_call_voice_stopped())::text')::text, 'true', 'and the state says so');
select is(tests.sqlstate_as('service_role',
            $$insert into public.atlas_calls (model, max_seconds) values ('gemini-4-live', 600)$$),
          '55000', 'no new call while stopped (token: 503 voice_offline)');
select tests.value_as('authenticated', $$select public.global_keys_resume('teste 122')::text$$, tests.claims(:'admin_id'));
select is(tests.sqlstate_as('service_role',
            $$insert into public.atlas_calls (model, max_seconds) values ('gemini-4-live', 600)$$),
          '00000', 'after the global keys are resumed, calls start again');

select * from finish();
rollback;
