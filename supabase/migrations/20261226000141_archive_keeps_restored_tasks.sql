-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9.4
--
-- A task brought back from the archive was archived again by the next nightly sweep: restoring clears
-- `archived_at`, but the sweep (014) looks only at how long ago the task was finished. A restore now
-- counts as recent activity: the task stays for `older_than` (7 days by default) after it, then the
-- sweep may take it again.
--
-- The restore is read from the audit trail (`task_events.type = 'unarchived'`, written by the app's
-- "restore"), so no column is added and tasks restored in the last days are covered too. The lookup is
-- per candidate task on task_events_task_idx (task_id, created_at desc).
--
-- Same signature, so the grants and the nightly pg_cron job of 014 stand; the revoke and grant are
-- repeated so that this file is right on its own.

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
       and not exists (select 1 from public.task_events e
                        where e.task_id = t.id
                          and e.type = 'unarchived'
                          and e.created_at >= now() - older_than)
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
  'Archives done/cancelled tasks older than the interval (default 7 days) and not restored within it, writes an "archived" task_events row for each, and returns the count. service_role only; runs nightly via pg_cron.';

revoke all on function public.archive_done_tasks(interval) from public, anon, authenticated;
grant execute on function public.archive_done_tasks(interval) to service_role;
