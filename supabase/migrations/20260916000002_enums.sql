-- docs/01-DATA-MODEL.md §2
-- Enums. `create type` has no IF NOT EXISTS, so each one is guarded.
-- Enum *order* is meaningful: task_priority sorts urgent < high < medium < low,
-- which is what project_stats.highest_priority (min()) relies on.
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'task_status') then
    create type public.task_status as enum ('inbox','todo','in_progress','blocked','review','done','cancelled');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'task_priority') then
    create type public.task_priority as enum ('urgent','high','medium','low');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'assignee_type') then
    create type public.assignee_type as enum ('admin','human','ai','guest','unassigned');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'task_origin') then
    create type public.task_origin as enum ('ui','webhook','hermes','atlas','share','seed');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'edge_kind') then
    create type public.edge_kind as enum ('depends_on','relates_to','blocks');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'agent_kind') then
    create type public.agent_kind as enum ('human','ai');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'approval_decision') then
    create type public.approval_decision as enum ('pending','approved','rejected','answered');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'decided_via') then
    create type public.decided_via as enum ('web','telegram','atlas','api');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'atlas_verdict') then
    create type public.atlas_verdict as enum ('critical','notify','ignore');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'share_scope') then
    create type public.share_scope as enum ('project','task_list');
  end if;
end $$;
