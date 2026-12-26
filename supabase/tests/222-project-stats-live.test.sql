-- Migration 20261226000122: project_stats leaves deleted tasks out of every count, still leaves
-- archived ones out of all but archived_count, and keeps its grants and security_invoker.
begin;
set local search_path = tests, public, extensions;
select plan(5);
select tests.make_project('ps-live') as proj \gset
insert into public.tasks (title, project_id, status, is_ai_blocker, priority, deleted_at, archived_at) values
  ('open',     :'proj', 'todo', false, 'low',    null,  null),
  ('hitl',     :'proj', 'todo', true,  'high',   null,  null),
  ('done',     :'proj', 'done', false, 'low',    null,  null),
  ('archived', :'proj', 'done', false, 'low',    null,  now()),
  ('gone',     :'proj', 'todo', true,  'urgent', now(), null),
  ('gone old', :'proj', 'done', false, 'low',    now(), now());
select is((select array[pending_count, hitl_count, done_count, archived_count]::int[] from public.project_stats
            where project_id = :'proj'), array[2, 1, 1, 1], 'deleted tasks count nowhere');
select is((select highest_priority::text from public.project_stats where project_id = :'proj'), 'high',
          'a deleted urgent task does not make the project urgent');
select is((select reloptions::text from pg_class where oid = 'public.project_stats'::regclass),
          '{security_invoker=on}', 'the view still runs with the caller''s rights');
select is(has_table_privilege('anon', 'public.project_stats', 'select'), false, 'anon still cannot read it');
select is(has_table_privilege('authenticated', 'public.project_stats', 'select')
          and has_table_privilege('service_role', 'public.project_stats', 'select'), true,
          'the app''s two roles still can');
select * from finish();
rollback;
