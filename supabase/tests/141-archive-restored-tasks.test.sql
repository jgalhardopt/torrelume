-- 141 — archive_done_tasks and restored tasks: a task brought back from the archive is not taken
-- again by the next sweep; it gets the full window again, counted from the restore. Everything the sweep
-- did before stays: old finished work goes, open and recent work stays, one 'archived' event each.
begin;
set local search_path = tests, public, extensions;
select plan(10);

select tests.make_project('test-restore') as p \gset
create function pg_temp.task(p_title text, p_status text) returns uuid language sql as $$
  insert into public.tasks (title, status, project_id)
  values (p_title, p_status::public.task_status, (select id from public.projects where slug = 'test-restore'))
  returning id;
$$;
create function pg_temp.archived(p_id uuid) returns boolean language sql as $$
  select archived_at is not null from public.tasks where id = p_id;
$$;

select pg_temp.task('old', 'done') as old_id \gset
select pg_temp.task('restored yesterday', 'done') as restored_id \gset
select pg_temp.task('restored long ago', 'done') as stale_id \gset
select pg_temp.task('recent', 'done') as recent_id \gset
select pg_temp.task('open', 'todo') as open_id \gset
-- The triggers of 004 stamp completed_at with now(): set the ages behind them.
alter table public.tasks disable trigger user;
update public.tasks set completed_at = now() - interval '30 days', updated_at = now() - interval '30 days'
 where id in (:'old_id', :'restored_id', :'stale_id');
update public.tasks set completed_at = now() - interval '1 day' where id = :'recent_id';
alter table public.tasks enable trigger user;

insert into public.task_events (task_id, type, actor, created_at)
values (:'restored_id', 'archived', 'system', now() - interval '20 days'),
       (:'restored_id', 'unarchived', 'admin', now() - interval '1 day'),
       (:'stale_id', 'unarchived', 'admin', now() - interval '8 days');

select is(tests.value_as('service_role', $$select public.archive_done_tasks()::text$$), '2',
          'the sweep takes the two that are old and not recently restored');
select ok(pg_temp.archived(:'old_id'), 'old finished work is archived');
select ok(not pg_temp.archived(:'restored_id'), 'a task restored yesterday stays');
select ok(pg_temp.archived(:'stale_id'), 'a task restored more than 7 days ago is archived again');
select ok(not pg_temp.archived(:'recent_id'), 'recent work stays');
select ok(not pg_temp.archived(:'open_id'), 'open work stays');
select is((select count(*)::int from public.task_events
            where type = 'archived' and actor = 'system' and task_id in (:'old_id', :'stale_id')),
          2, 'one archived event per task taken');
select is(tests.value_as('service_role', $$select public.archive_done_tasks('1 hour')::text$$), '2',
          'the window is the caller''s: with 1 hour, the restored one and the recent one go too');
select ok(pg_temp.archived(:'restored_id') and pg_temp.archived(:'recent_id'), 'both archived');
select is(tests.sqlstate_as('authenticated', $$select public.archive_done_tasks()$$), '42501',
          'still service_role only');

select * from finish();
rollback;
