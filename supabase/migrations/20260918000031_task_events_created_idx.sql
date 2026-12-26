-- A global activity feed reads `task_events` newest-first across every task.
-- The only existing index is `(task_id, created_at desc)`, which cannot serve a global
-- `order by created_at desc`. Additive and idempotent.

create index if not exists task_events_created_idx
  on public.task_events (created_at desc);
