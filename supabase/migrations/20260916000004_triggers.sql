-- docs/01-DATA-MODEL.md §4
-- updated_at triggers (moddatetime) and the task status audit trigger.

-- updated_at ----------------------------------------------------------------
drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function extensions.moddatetime(updated_at);

drop trigger if exists tasks_set_updated_at on public.tasks;
create trigger tasks_set_updated_at
  before update on public.tasks
  for each row execute function extensions.moddatetime(updated_at);

-- lifecycle timestamps ------------------------------------------------------
-- Keeps started_at / completed_at in step with status so the UI never has to
-- guess. Runs BEFORE so it can mutate NEW.
create or replace function public.tasks_sync_lifecycle()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'in_progress' and new.started_at is null then
      new.started_at := now();
    end if;

    if new.status = 'done' then
      if new.completed_at is null then
        new.completed_at := now();
      end if;
    elsif old.status = 'done' then
      new.completed_at := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists tasks_sync_lifecycle on public.tasks;
create trigger tasks_sync_lifecycle
  before update of status on public.tasks
  for each row execute function public.tasks_sync_lifecycle();

-- status audit --------------------------------------------------------------
-- Server code sets `select set_config('torrelume.actor', 'hermes:dev', true)` inside its
-- transaction; when nothing is set the event is attributed to 'system'.
create or replace function public.tasks_log_status_change()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    insert into public.task_events (task_id, type, actor, payload)
    values (
      new.id,
      'status',
      coalesce(nullif(current_setting('torrelume.actor', true), ''), 'system'),
      jsonb_build_object('from', old.status, 'to', new.status)
    );
  end if;
  return null;
end;
$$;

drop trigger if exists tasks_log_status_change on public.tasks;
create trigger tasks_log_status_change
  after update of status on public.tasks
  for each row execute function public.tasks_log_status_change();
