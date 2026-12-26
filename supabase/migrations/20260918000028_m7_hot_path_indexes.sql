-- Two missing indexes on hot paths.
--
-- `tasks (assignee_id)` and `tasks (project_id, status)` already existed
-- (`20260916000003_tables.sql`), so they are not repeated here. What was missing:
--
--   1. the settings decision-log reads the last 30 days of `atlas_decisions` across *all* tasks;
--      the only index was `(task_id, created_at desc)`, so a global `order by created_at desc`
--      seq-scanned. A plain `(created_at desc)` index serves it.
--   2. open tasks are filtered/sorted by `deadline_at` for the master list's urgency sort; the
--      existing `(priority, deadline_at)` partial index does not help a deadline-only range.
--
-- Both are `if not exists`, so re-running is safe.

create index if not exists atlas_decisions_created_idx
  on public.atlas_decisions (created_at desc);

create index if not exists tasks_deadline_open_idx
  on public.tasks (deadline_at)
  where archived_at is null and status not in ('done', 'cancelled');
