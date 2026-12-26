-- docs/01-DATA-MODEL.md §6 — Database Webhook -> Atlas triage (UPDATE half).
--
-- 000008 shipped the INSERT-side trigger with the vault-read + pg_net POST logic inlined.
-- This migration factors that call out into a shared public.atlas_notify(payload jsonb)
-- function -- both notify_atlas_on_task_insert() (re-created here, `create or replace`,
-- same name/signature 000008 already wired to the tasks_atlas_monitor trigger) and the new
-- escalate-on-UPDATE trigger use it. 000008's own file is untouched.
--
-- Escalation rule mirrors src/lib/atlas/service.ts:
--   qualifies(task) = task.is_ai_blocker OR task.priority = 'urgent'
--   skipReason(): an UPDATE is "not_an_escalation" (silently skipped by the route) when
--     old_record already qualified -- i.e. only a transition into qualifying is real.
-- The trigger's WHEN clause below requires NEW to qualify AND OLD to *not* qualify, which
-- is exactly that transition. It is intentionally broader than the route's full check (it
-- does not also filter closed status / dedupe -- the route re-validates every delivery and
-- always answers 200, so a slightly-too-eager trigger just costs a triage call, never a bad
-- write) but it can never fire on a no-op update: if OLD already qualified, the WHEN clause
-- is false, and if NEW does not qualify, it's false too. A title edit on an already-urgent
-- task, or any change to a task that stays medium/low priority and non-blocking, sends
-- nothing.
--
-- Inert by default: atlas_notify() no-ops (raise notice, no exception) until the operator
-- runs `select vault.create_secret('<random>','torrelume_webhook_secret');` once -- see
-- docs/01-DATA-MODEL.md §6.

create or replace function public.atlas_notify(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  secret text;
begin
  -- Guard: no vault secret (or no vault at all) => stay quiet, never fail the write.
  begin
    select decrypted_secret into secret
      from vault.decrypted_secrets
     where name = 'torrelume_webhook_secret';
  exception when others then
    secret := null;
  end;

  if secret is null then
    raise notice 'atlas_notify: torrelume_webhook_secret not set; skipping % delivery', payload->>'type';
    return;
  end if;

  -- Never let a failed notification roll back the write that triggered it.
  begin
    perform net.http_post(
      url     := 'https://app.example.com/api/jarvis/monitor',
      headers := jsonb_build_object('Content-Type','application/json','X-Torrelume-Secret', secret),
      body    := payload,
      timeout_milliseconds := 5000
    );
  exception when others then
    raise warning 'atlas_notify failed for payload %: %', payload, sqlerrm;
  end;
end;
$$;
comment on function public.atlas_notify(jsonb) is
  'Shared pg_net POST to the Atlas monitor route. Reads torrelume_webhook_secret from Vault; no-ops (raise notice) if unset. Used by both the insert and escalate-on-update tasks triggers.';

-- Re-point 000008's insert trigger function at the shared helper. Same name/signature, so
-- the existing tasks_atlas_monitor trigger (created in 000008) picks this up automatically
-- via `create or replace` -- no trigger DDL needed here for the insert side.
create or replace function public.notify_atlas_on_task_insert()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not (new.is_ai_blocker or new.priority = 'urgent') then
    return new;
  end if;

  perform public.atlas_notify(jsonb_build_object(
    'type', 'INSERT',
    'table', 'tasks',
    'schema', 'public',
    'record', row_to_json(new),
    'old_record', null
  ));

  return new;
end;
$$;

-- New: escalate-on-UPDATE. WHEN clause does the qualification check so the function body
-- (and pg_net call) never even runs for a non-escalating update.
create or replace function public.notify_atlas_on_task_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  perform public.atlas_notify(jsonb_build_object(
    'type', 'UPDATE',
    'table', 'tasks',
    'schema', 'public',
    'record', row_to_json(new),
    'old_record', row_to_json(old)
  ));

  return new;
end;
$$;
comment on function public.notify_atlas_on_task_update() is
  'Fires only when a task transitions into is_ai_blocker or priority=urgent (see tasks_atlas_monitor_update trigger WHEN clause). Payload mirrors docs/02-API-CONTRACTS.md §3.';

drop trigger if exists tasks_atlas_monitor_update on public.tasks;
create trigger tasks_atlas_monitor_update
  after update on public.tasks
  for each row
  when (
    (new.is_ai_blocker or new.priority = 'urgent')
    and not (old.is_ai_blocker or old.priority = 'urgent')
  )
  execute function public.notify_atlas_on_task_update();
