-- Function EXECUTE grants.
--
-- Postgres grants EXECUTE on a new function to PUBLIC by default, and PostgREST
-- exposes every callable function in the `public` schema as `POST /rpc/<name>`.
-- `public.atlas_notify(jsonb)` is `security definer`: it reads
-- `torrelume_webhook_secret` out of Vault and POSTs an arbitrary caller-supplied
-- payload to `/api/jarvis/monitor` with that secret in `X-Torrelume-Secret`. With
-- the default grant, anyone holding the publishable key could call it as `anon`
-- and forge a Database-Webhook delivery (fake urgent/HITL tasks -> fake Telegram
-- alerts, `atlas_decisions` rows and LLM spend) without ever knowing the secret.
--
-- Nothing calls `atlas_notify` except the two trigger functions in 000009, and
-- those are `security definer` too, so they execute as the owner and keep their
-- own rights after this revoke. 000008/000009 are left untouched (migrations are
-- append-only).
--
-- The trigger functions and `handle_new_user()` cannot be reached over RPC
-- (PostgREST skips functions returning `trigger`), but they are revoked as well
-- so the whole surface is closed by inspection rather than by a PostgREST
-- implementation detail. `is_admin()` (000006) and `promote_admin(text)`
-- (000010) already ship with explicit grants and are deliberately not touched.

revoke all on function public.atlas_notify(jsonb) from public;
revoke all on function public.atlas_notify(jsonb) from anon, authenticated;

revoke all on function public.notify_atlas_on_task_insert() from public;
revoke all on function public.notify_atlas_on_task_insert() from anon, authenticated;

revoke all on function public.notify_atlas_on_task_update() from public;
revoke all on function public.notify_atlas_on_task_update() from anon, authenticated;

revoke all on function public.handle_new_user() from public;
revoke all on function public.handle_new_user() from anon, authenticated;

revoke all on function public.tasks_sync_lifecycle() from public;
revoke all on function public.tasks_sync_lifecycle() from anon, authenticated;

revoke all on function public.tasks_log_status_change() from public;
revoke all on function public.tasks_log_status_change() from anon, authenticated;

-- Defence in depth: pg_net's own schema. It is not in PostgREST's exposed
-- schema list, so `net.http_post` is not reachable over the API today -- this
-- makes that true at the grant level too, and survives someone adding `net` to
-- `db-schemas` by accident. Guarded: the schema only exists once pg_net is
-- installed (000008 installs it when the platform offers it).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'net') then
    execute 'revoke all on schema net from anon, authenticated';
    execute 'revoke all on all functions in schema net from anon, authenticated';
  end if;
end $$;
