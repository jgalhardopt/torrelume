-- 150 — cron_heartbeats: one row per scheduled route, written by the routes (service_role), read by the
-- admin only.
begin;
set local search_path = tests, public, extensions;
select plan(9);

select tests.make_user('heartbeat-admin@example.test', true) as admin_id \gset
select tests.make_user('heartbeat-other@example.test', false) as other_id \gset

select is(tests.value_as('service_role',
            $$insert into public.cron_heartbeats (job, last_run_at) values ('test-job', '2026-12-26T10:00:00Z')
              on conflict (job) do update set last_run_at = excluded.last_run_at returning job$$),
          'test-job', 'a route writes its first beat');
select is(tests.value_as('service_role',
            $$insert into public.cron_heartbeats (job, last_run_at) values ('test-job', '2026-12-26T10:01:00Z')
              on conflict (job) do update set last_run_at = excluded.last_run_at
              returning (last_run_at = '2026-12-26T10:01:00Z')::text$$),
          'true', 'the next beat updates the same row');
select is(tests.sqlstate_as('service_role',
            $$insert into public.cron_heartbeats (job) values ('/api/cron/Mail')$$),
          '23514', 'a job is a short lower-case name');
select is(tests.sqlstate_as('service_role', $$delete from public.cron_heartbeats$$),
          '42501', 'nothing deletes a beat');

select is(tests.value_as('authenticated', $$select count(*)::text from public.cron_heartbeats where job = 'test-job'$$,
                         tests.claims(:'admin_id')), '1', 'the admin reads it');
select is(tests.value_as('authenticated', $$select count(*)::text from public.cron_heartbeats$$,
                         tests.claims(:'other_id')), '0', 'another signed-in user sees no row');
select is(tests.sqlstate_as('authenticated', $$update public.cron_heartbeats set last_run_at = now()$$,
                            tests.claims(:'admin_id')), '42501', 'not even the admin session writes one');
select is(tests.sqlstate_as('anon', $$select * from public.cron_heartbeats$$),
          '42501', 'anon has no access');
select ok((select relrowsecurity from pg_class where oid = 'public.cron_heartbeats'::regclass),
          'row level security is on');

select * from finish();
rollback;
