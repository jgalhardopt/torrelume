-- 120 (ADR-0027 A4) — a kept call transcript: admin only (anon holds nothing, a
-- non-admin sees and writes nothing), one per conversation, 1–100000 characters, gone with its
-- conversation, not in the Realtime publication; and a call logged from a transcript is a
-- `source = 'transcript'` interaction (the owner's or Atlas's).
begin;
set local search_path = tests, public, extensions;
select plan(16);

select tests.make_user('transcripts-admin@test.local', true) as admin_id \gset
select tests.make_user('transcripts-viewer@test.local', false) as viewer_id \gset
select tests.make_project('test-transcripts') as proj \gset

insert into public.interactions (kind, direction, project_id, source, created_by, ai_summary_md)
values ('call', 'out', :'proj', 'transcript', 'owner', E'Assunto: Obras\nO que se falou: Prazos.\nDecisões: —\nPróximo passo: —')
returning id as call1 \gset
insert into public.interactions (kind, direction, source, created_by, summary_md)
values ('call', 'in', 'transcript', 'owner', 'Assunto: Visita')
returning id as call2 \gset
insert into public.interaction_transcripts (interaction_id, body_md) values (:'call1', 'Olá Tom, é o Alex.');

-- 1. access ------------------------------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.interaction_transcripts'::regclass),
          'interaction_transcripts: RLS on');
select ok(not has_table_privilege('anon', 'public.interaction_transcripts', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
          'anon holds nothing');
select ok(not has_table_privilege('service_role', 'public.interaction_transcripts', 'TRUNCATE'),
          'service_role privileges narrowed from the default ALL');
select is((select count(*)::int from pg_policies
            where schemaname = 'public' and tablename = 'interaction_transcripts'
              and policyname = 'admin_all' and cmd = 'ALL' and roles = '{authenticated}'),
          1, 'one admin_all policy for authenticated');
select is(tests.value_as('authenticated',
            format('select count(*) from public.interaction_transcripts where interaction_id = %L', :'call1'),
            tests.claims(:'viewer_id')),
          '0', 'non-admin sees no transcript');
select is(tests.sqlstate_as('authenticated',
            format($$insert into public.interaction_transcripts (interaction_id, body_md) values (%L, 'x')$$, :'call2'),
            tests.claims(:'viewer_id')),
          '42501', 'non-admin cannot keep a transcript');
select is(tests.value_as('authenticated',
            format('select body_md from public.interaction_transcripts where interaction_id = %L', :'call1'),
            tests.claims(:'admin_id')),
          'Olá Tom, é o Alex.', 'admin reads the transcript');
select is(tests.sqlstate_as('authenticated',
            format($$insert into public.interaction_transcripts (interaction_id, body_md) values (%L, 'Bom dia.')$$, :'call2'),
            tests.claims(:'admin_id')),
          '00000', 'admin keeps a transcript');

-- 2. shape ---------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role',
            format($$insert into public.interaction_transcripts (interaction_id, body_md) values (%L, 'outra')$$, :'call1')),
          '23505', 'one transcript per conversation');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.interaction_transcripts (interaction_id, body_md) values (%L, '')$$, gen_random_uuid())),
          '23514', 'an empty transcript is refused');
select is(tests.sqlstate_as('service_role',
            format($$update public.interaction_transcripts set body_md = repeat('a', 100001) where interaction_id = %L$$, :'call1')),
          '23514', 'over 100000 characters is refused');
select is(tests.sqlstate_as('service_role',
            format($$insert into public.interaction_transcripts (interaction_id, body_md) values (%L, 'x')$$, gen_random_uuid())),
          '23503', 'a transcript belongs to an existing conversation');
select ok(not exists (select 1 from pg_publication_tables
                       where pubname = 'supabase_realtime' and tablename = 'interaction_transcripts'),
          'not published to Realtime');

-- 3. the conversation ------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role',
            $$insert into public.interactions (kind, direction, source, created_by, ai_summary_md)
              values ('call', 'out', 'transcript', 'atlas', 'Assunto: x')$$),
          '00000', 'Atlas may log a call from a transcript (source transcript)');
delete from public.interactions where id = :'call1';
select is((select count(*)::int from public.interaction_transcripts where interaction_id = :'call1'), 0,
          'deleting the conversation deletes its transcript');
select is((select count(*)::int from public.interaction_transcripts where interaction_id = :'call2'), 1,
          'another conversation keeps its own');

select * from finish();
rollback;
