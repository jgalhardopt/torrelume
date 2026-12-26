-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9
--
-- The archive itself: one function, one trigger, one (optional) cron job.
--
--   archive_done_tasks(interval)  sweeps finished work into the archive and logs a task_events
--                                 row per task. Service-role only.
--   tasks_queue_archive_purge     AFTER UPDATE on tasks: when archived_at flips from null, every
--                                 attachment of that task that owns bytes is queued for deletion.
--
-- Why a queue and not a pg_net call: the existing atlas_notify() pattern (000009) posts to the
-- app and forgets. Deleting storage objects has to be *durable* -- a missed POST would leave
-- paid-for bytes in the bucket with nothing left in the schema pointing at them. The queue is
-- the record of intent; /api/cron/archive drains it with the service role, deletes
-- the objects from the task-media bucket, deletes the task_attachments rows, and stamps
-- purged_at. A failed drain simply retries on the next pass (attempts/last_error).
--
-- task_events.type is plain text (20260916000003_tables.sql), not an enum, so 'archived' needs no
-- type change -- it joins 'created','status','assigned','comment','atlas.triaged', ...

-- 1. queue filler -----------------------------------------------------------
create or replace function public.tasks_queue_archive_purge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.archive_purge_queue (attachment_id, task_id, bucket_id, storage_path, thumb_path)
  select a.id, a.task_id, 'task-media', a.storage_path, a.thumb_path
    from public.task_attachments a
   where a.task_id = new.id
     and a.storage_path is not null          -- kind url owns no bytes; nothing to purge
  on conflict (attachment_id) do nothing;     -- un-archive + re-archive must not double-queue

  return null;
end;
$$;
comment on function public.tasks_queue_archive_purge() is
  'AFTER UPDATE on tasks: queues every byte-owning attachment of a newly archived task for storage deletion.';

drop trigger if exists tasks_queue_archive_purge on public.tasks;
create trigger tasks_queue_archive_purge
  after update of archived_at on public.tasks
  for each row
  when (old.archived_at is null and new.archived_at is not null)
  execute function public.tasks_queue_archive_purge();

-- 2. the sweep --------------------------------------------------------------
-- completed_at is null for 'cancelled' tasks (and for anything imported straight into a closed
-- status), so the age test falls back to updated_at. Both are maintained by the triggers in
-- 000004. Returns the number of tasks archived by this call.
create or replace function public.archive_done_tasks(older_than interval default '7 days')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  with archived as (
    update public.tasks t
       set archived_at = now()
     where t.status in ('done','cancelled')
       and t.archived_at is null
       and coalesce(t.completed_at, t.updated_at) < now() - older_than
    returning t.id
  )
  insert into public.task_events (task_id, type, actor, payload)
  select a.id,
         'archived',
         coalesce(nullif(current_setting('torrelume.actor', true), ''), 'system'),
         jsonb_build_object('older_than', older_than::text)
    from archived a;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
comment on function public.archive_done_tasks(interval) is
  'Archives done/cancelled tasks older than the interval (default 7 days), writes an "archived" task_events row for each, and returns the count. service_role only; runs nightly via pg_cron.';

-- Supabase's default privileges grant EXECUTE to anon, authenticated and service_role on every
-- new function, and `revoke ... from public` does not undo an explicit grant (see 000012). This
-- is a security definer function that mutates tasks, so revoke explicitly by role.
revoke all on function public.archive_done_tasks(interval) from public, anon, authenticated;
grant execute on function public.archive_done_tasks(interval) to service_role;

revoke all on function public.tasks_queue_archive_purge() from public, anon, authenticated;

-- 3. nightly job ------------------------------------------------------------
-- 03:15 UTC daily. cron.schedule() upserts by job name, so re-running this migration re-points
-- the same job instead of creating a second one.
do $archive$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('torrelume-archive-daily', '15 3 * * *', $cron$select public.archive_done_tasks()$cron$);
    raise notice 'archive: scheduled torrelume-archive-daily (15 3 * * *)';
  else
    raise notice 'archive: pg_cron not installed; nothing scheduled. Enable it once (dashboard > Database > Extensions, or: create extension pg_cron with schema pg_catalog;) then run: select cron.schedule(''torrelume-archive-daily'', ''15 3 * * *'', $$select public.archive_done_tasks()$$);';
  end if;
end $archive$;
