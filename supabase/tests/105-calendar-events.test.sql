-- 100–101 (ADR-0023) — calendar_events: admin only (anon and non-admin users read and write nothing,
-- the service role works), the shape checks hold (end before start, all-day inclusive end, status
-- vocabularies, unique uid), context links null out, Realtime carries it, and the mandate capability
-- catalogue holds calendar.read / calendar.write.
begin;
set local search_path = tests, public, extensions;
select plan(26);

select tests.make_user('cal-admin@test.local', true) as admin_id \gset
select tests.make_user('cal-viewer@test.local', false) as viewer_id \gset
select tests.make_project('test-cal') as proj \gset
insert into public.tasks (project_id, title) values (:'proj', 'cal task') returning id as task_id \gset

-- One row, so "sees nothing" is not just "there is nothing".
insert into public.calendar_events (uid, title, starts_at, ends_at, project_id, task_id, created_by)
values ('fixture-1@app.example.test', 'Reunião', '2026-12-10 10:00+00', '2026-12-10 11:00+00',
        :'proj', :'task_id', 'owner')
returning id as ev \gset

-- 1. table, RLS, grants, realtime ------------------------------------------------------------------------
select ok((select relrowsecurity from pg_class where oid = 'public.calendar_events'::regclass),
          'calendar_events: RLS on');
select ok(not has_any_column_privilege('anon', 'public.calendar_events', 'SELECT,INSERT,UPDATE,REFERENCES'),
          'anon holds no privilege on calendar_events');
select ok(not has_table_privilege('service_role', 'public.calendar_events', 'TRUNCATE'),
          'service_role cannot truncate it (narrowed from the default ALL)');
select ok(exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calendar_events'),
          'calendar_events is in the supabase_realtime publication');
select ok(exists (select 1 from pg_policies
                   where schemaname = 'public' and tablename = 'calendar_events' and policyname = 'admin_all'
                     and qual ~* 'select\s+(public\.)?is_admin\(\)'),
          'admin_all checks is_admin() as an InitPlan (088 shape)');

-- 2. anon ------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', 'select 1 from public.calendar_events limit 1'), '42501',
          'anon: read refused');
select is(tests.sqlstate_as('anon',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('anon@app.example.test', 'x', now(), now() + interval '1 hour', 'owner')$$), '42501',
  'anon: insert refused');

-- 3. authenticated, not admin ----------------------------------------------------------------------------
select is(tests.value_as('authenticated', 'select count(*) from public.calendar_events',
                         tests.claims(:'viewer_id')), '0', 'non-admin sees no event');
select is(tests.sqlstate_as('authenticated',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('viewer@app.example.test', 'x', now(), now() + interval '1 hour', 'owner')$$,
  tests.claims(:'viewer_id')), '42501', 'non-admin cannot insert');
select is(tests.value_as('authenticated',
  format($$with u as (update public.calendar_events set title = 'hijack' where id = %L returning 1)
           select count(*) from u$$, :'ev'),
  tests.claims(:'viewer_id')), '0', 'non-admin updates nothing');
select is(tests.value_as('authenticated',
  format($$with d as (delete from public.calendar_events where id = %L returning 1) select count(*) from d$$, :'ev'),
  tests.claims(:'viewer_id')), '0', 'non-admin deletes nothing');

-- 4. admin and the service role --------------------------------------------------------------------------
-- Its own row only: a database in use has events of its own.
select is(tests.value_as('authenticated', format('select count(*) from public.calendar_events where id = %L', :'ev'),
                         tests.claims(:'admin_id')), '1', 'admin reads the event');
select is(tests.sqlstate_as('authenticated',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('admin-1@app.example.test', 'Dentista', '2026-12-11 09:00+00', '2026-12-11 09:30+00', 'owner')$$,
  tests.claims(:'admin_id')), '00000', 'admin inserts');
select is(tests.value_as('authenticated',
  format($$with u as (update public.calendar_events set sequence = sequence + 1, status = 'cancelled'
                      where id = %L returning sequence) select sequence from u$$, :'ev'),
  tests.claims(:'admin_id')), '1', 'admin updates (sequence bumped, cancelled)');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by, remind_at)
    values ('svc-1@app.example.test', 'Atlas marcou', '2026-12-12 15:00+00', '2026-12-12 16:00+00', 'atlas',
            '2026-12-12 14:45+00')$$), '00000', 'service_role inserts (the server''s path)');
select is(tests.value_as('service_role',
  $$select count(*) from public.calendar_events where uid = 'svc-1@app.example.test'$$), '1',
  'service_role reads');

-- 5. constraints -----------------------------------------------------------------------------------------
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('bad-1@app.example.test', 'x', '2026-12-10 11:00+00', '2026-12-10 10:00+00', 'owner')$$),
  '23514', 'ends before start is rejected');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('bad-2@app.example.test', 'x', '2026-12-10 10:00+00', '2026-12-10 10:00+00', 'owner')$$),
  '23514', 'a timed event that ends when it starts is rejected');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, all_day, created_by)
    values ('allday-1@app.example.test', 'Feriado', '2026-12-08 00:00+00', '2026-12-08 00:00+00', true, 'owner')$$),
  '00000', 'a one-day all-day event (ends_at = starts_at, inclusive) is accepted');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, status, created_by)
    values ('bad-3@app.example.test', 'x', now(), now() + interval '1 hour', 'deleted', 'owner')$$),
  '23514', 'an unknown status is rejected');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, invite_status, created_by)
    values ('bad-4@app.example.test', 'x', now(), now() + interval '1 hour', 'queued', 'owner')$$),
  '23514', 'an unknown invite_status is rejected');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('fixture-1@app.example.test', 'x', now(), now() + interval '1 hour', 'owner')$$),
  '23505', 'a duplicate uid is rejected');
select is(tests.sqlstate_as('service_role',
  $$insert into public.calendar_events (uid, title, starts_at, ends_at, created_by)
    values ('bad-5@app.example.test', '   ', now(), now() + interval '1 hour', 'owner')$$),
  '23514', 'a blank title is rejected');

-- 6. context links null out ------------------------------------------------------------------------------
delete from public.tasks where id = :'task_id';
select is((select task_id::text from public.calendar_events where id = :'ev'), null,
          'deleting the task leaves the event, task_id null');

-- 7. capabilities (101) ----------------------------------------------------------------------------------
select ok('calendar.read' = any (enum_range(null::public.mandate_capability)::text[]),
          'mandate_capability holds calendar.read');
select ok('calendar.write' = any (enum_range(null::public.mandate_capability)::text[]),
          'mandate_capability holds calendar.write');

select * from finish();
rollback;
