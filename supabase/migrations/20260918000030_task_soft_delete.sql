-- ADR-0013 — tasks are soft-deleted so a delete can be undone.
--
-- `deleteTask` used to hard-delete, cascading the task's events and attachments; the owner had no
-- way back. A `deleted_at` timestamp marks the row instead, every read excludes it, and
-- `restoreTask` clears it. The row (and its history) survives.
--
-- Additive and nullable; existing rows are live. The partial index keeps the "live tasks" scans
-- (the common case) as cheap as before.

alter table public.tasks
  add column if not exists deleted_at timestamptz;

comment on column public.tasks.deleted_at is
  'Soft-delete marker. Non-null = removed from every read; `restoreTask` clears it.';

create index if not exists tasks_deleted_idx
  on public.tasks (deleted_at)
  where deleted_at is not null;
