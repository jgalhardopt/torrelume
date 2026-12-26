-- docs/01-DATA-MODEL.md §6 — Database Webhook -> Atlas triage.
--
-- This is the INSERT half only. The UPDATE-side trigger (escalation to urgent /
-- HITL after creation) lands in its own migration, 000009.
--
-- The migration is inert until the operator creates the shared secret, once, from
-- the SQL editor:
--   select vault.create_secret('<random>', 'torrelume_webhook_secret');
-- Until then the trigger reads no secret and returns without calling out, so
-- applying this file on a fresh project is safe.

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    execute 'create extension if not exists pg_net with schema extensions';
  else
    raise notice 'pg_net not available; tasks_atlas_monitor will no-op until it is installed';
  end if;
end $$;

create or replace function public.notify_atlas_on_task_insert()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  secret text;
begin
  if not (new.is_ai_blocker or new.priority = 'urgent') then
    return new;
  end if;

  -- Guard: no vault secret (or no vault at all) => stay quiet.
  begin
    select decrypted_secret into secret
      from vault.decrypted_secrets
     where name = 'torrelume_webhook_secret';
  exception when others then
    secret := null;
  end;

  if secret is null then
    return new;
  end if;

  -- Never let a failed notification roll back the insert.
  begin
    perform net.http_post(
      url     := 'https://app.example.com/api/jarvis/monitor',
      headers := jsonb_build_object('Content-Type','application/json','X-Torrelume-Secret', secret),
      body    := jsonb_build_object('type','INSERT','table','tasks','record', to_jsonb(new)),
      timeout_milliseconds := 5000
    );
  exception when others then
    raise warning 'notify_atlas_on_task_insert failed for task %: %', new.id, sqlerrm;
  end;

  return new;
end;
$$;

drop trigger if exists tasks_atlas_monitor on public.tasks;
create trigger tasks_atlas_monitor
  after insert on public.tasks
  for each row execute function public.notify_atlas_on_task_insert();
