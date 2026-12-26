-- docs/self-hosting.md — what a fresh install needs from the database: earlier migrations carried
-- defaults that do not fit every install, or left a step to be done by hand.
--
--   1. atlas_notify() has no built-in address: without `torrelume_monitor_url` nothing is sent, and a
--      failed send logs no task content.
--   2. set_atlas_webhook() writes the two Vault values, so setup needs no SQL editor.
--   3. promote_admin() works on a confirmed auth user, never on a stale or unconfirmed address;
--      profiles.email follows auth.users.email.
--   4. Explicit grants: a Supabase project created after 30 May 2026 gives new tables in `public` no
--      privileges at all, so the ones the app always relied on are written down here.
--   5. Default privileges: a new function is callable by nobody, TRUNCATE goes to nobody.
--   6. pg_cron, its two jobs and the storage buckets, checked again: 014, 017, 042 and 109 skip them
--      with a notice when the extension or the schema is not there yet.
--
-- On a database that already has its values, grants, jobs and buckets, sections 2, 4 and 6 change
-- nothing. Idempotent. Runs as `postgres`, also after supabase/hardening/harden-supabase-admin.sql.

-- 1. atlas_notify: no default address ---------------------------------------------------------------
-- Migration 036 fell back to a fixed address when `torrelume_monitor_url` was not set. The request carries the whole
-- task and the install's own webhook secret, so an unset address has to mean "do not send".
create or replace function public.atlas_notify(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  secret text;
  target text;
begin
  -- No Vault, or no value in it => stay quiet, never fail the write that got us here.
  begin
    select max(decrypted_secret) filter (where name = 'torrelume_webhook_secret'),
           nullif(btrim(max(decrypted_secret) filter (where name = 'torrelume_monitor_url')), '')
      into secret, target
      from vault.decrypted_secrets
     where name in ('torrelume_webhook_secret', 'torrelume_monitor_url');
  exception when others then
    secret := null;
    target := null;
  end;

  if secret is null or target is null then
    raise notice 'atlas_notify: % not set; skipping % delivery',
      case when secret is null then 'torrelume_webhook_secret' else 'torrelume_monitor_url' end, payload->>'type';
    return;
  end if;

  -- Never let a failed notification roll back the write that triggered it. The log line names the
  -- task and the error code only: the payload is the task's text, and an error message may quote it.
  begin
    perform net.http_post(
      url     := target,
      headers := jsonb_build_object('Content-Type','application/json','X-Torrelume-Secret', secret),
      body    := payload,
      timeout_milliseconds := 5000
    );
  exception when others then
    raise warning 'atlas_notify: % delivery for task % failed (SQLSTATE %)',
      payload->>'type', payload #>> '{record,id}', sqlstate;
  end;
end;
$$;
comment on function public.atlas_notify(jsonb) is
  'Shared pg_net POST to the Atlas monitor route, used by the insert and escalate-on-update tasks triggers. Reads torrelume_webhook_secret and torrelume_monitor_url from Vault (public.set_atlas_webhook) and sends nothing unless both are set. Logs the task id and SQLSTATE of a failed send, never the payload.';

revoke all on function public.atlas_notify(jsonb) from public, anon, authenticated, service_role;

-- 2. The two Vault values -----------------------------------------------------------------------------
-- null leaves a value as it is; an empty address removes it, which turns the deliveries off.
--
-- The stored secret goes out with every delivery, so whoever may move the address could collect it. A
-- new origin therefore needs a new secret in the same call, also when no address was set before. Only
-- the origin is taken from the caller; the path is the app's own.
create or replace function public.set_atlas_webhook(p_secret text default null, p_monitor_url text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_path       constant text := '/api/jarvis/monitor';
  v_given      text := btrim(p_monitor_url);
  v_url        text;             -- what will be stored: null = keep, '' = remove
  v_origin     text;
  v_old_url    text;
  v_old_secret text;
  v_secret     boolean;
  v_address    boolean;
begin
  if p_secret is not null and (char_length(p_secret) < 16 or char_length(p_secret) > 512 or p_secret ~ '\s') then
    raise exception 'set_atlas_webhook: the secret must be 16-512 characters without spaces' using errcode = '22023';
  end if;
  if v_given = '' then
    v_url := '';
  elsif v_given is not null then
    v_origin := lower(substring(v_given from '^([Hh][Tt][Tt][Pp][Ss]?://[A-Za-z0-9.:\[\]_-]+)' || c_path || '$'));
    if v_origin is null or char_length(v_origin) > 300 then
      raise exception 'set_atlas_webhook: the address must be http(s)://<host>%', c_path using errcode = '22023';
    end if;
    v_url := v_origin || c_path;
  end if;

  select d.decrypted_secret into v_old_secret from vault.decrypted_secrets d where d.name = 'torrelume_webhook_secret';
  select d.decrypted_secret into v_old_url from vault.decrypted_secrets d where d.name = 'torrelume_monitor_url';
  if v_url <> '' and p_secret is null and v_url is distinct from v_old_url then
    raise exception 'set_atlas_webhook: another address needs a new secret in the same call' using errcode = '42501';
  end if;

  v_secret  := p_secret is not null and p_secret is distinct from v_old_secret;
  v_address := v_url is not null and nullif(v_url, '') is distinct from v_old_url;

  if v_secret then
    if v_old_secret is null then
      perform vault.create_secret(p_secret, 'torrelume_webhook_secret', 'Atlas webhook (docs/self-hosting.md)');
    else
      perform vault.update_secret(s.id, p_secret) from vault.secrets s where s.name = 'torrelume_webhook_secret';
    end if;
  end if;
  if v_address then
    if v_url = '' then
      delete from vault.secrets s where s.name = 'torrelume_monitor_url';
    elsif v_old_url is null then
      perform vault.create_secret(v_url, 'torrelume_monitor_url', 'Atlas webhook (docs/self-hosting.md)');
    else
      perform vault.update_secret(s.id, v_url) from vault.secrets s where s.name = 'torrelume_monitor_url';
    end if;
  end if;

  if v_secret or v_address then
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values ('system', 'atlas_webhook.changed', 'vault:atlas_webhook', 'allowed',
            jsonb_build_object('secret_changed', v_secret, 'address_changed', v_address,
                               'from', v_old_url, 'to', case when v_address then nullif(v_url, '') else v_old_url end));
  end if;

  return jsonb_build_object(
    'secret_set', v_secret or v_old_secret is not null,
    'monitor_url', case when v_address then nullif(v_url, '') else v_old_url end
  );
end;
$$;
comment on function public.set_atlas_webhook(text, text) is
  'Setup: writes torrelume_webhook_secret and torrelume_monitor_url to Vault for atlas_notify(). null keeps a value, an empty address removes it; another origin needs a new secret in the same call. Returns {secret_set, monitor_url}, never the secret; each change is an audit_log row. service_role only.';

revoke all on function public.set_atlas_webhook(text, text) from public, anon, authenticated;
grant execute on function public.set_atlas_webhook(text, text) to service_role;

-- 3. The admin -----------------------------------------------------------------------------------------
-- The profile row is written at sign-up, before the address is confirmed, and used to keep that address
-- for good. Promoting by profiles.email could therefore pick an account that registered somebody else's
-- address first, or one that has changed its own since. auth.users is the only source now.
create or replace function public.promote_admin(user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email     text;
  v_confirmed timestamptz;
begin
  select u.email, u.email_confirmed_at into v_email, v_confirmed
    from auth.users u
   where u.id = promote_admin.user_id;
  if not found or coalesce(v_email, '') = '' then
    raise exception 'promote_admin: no user % with an email address', promote_admin.user_id using errcode = 'P0002';
  end if;
  if v_confirmed is null then
    raise exception 'promote_admin: the address of user % is not confirmed', promote_admin.user_id
      using errcode = '42501', hint = 'Run npm run setup, which creates a confirmed account.';
  end if;

  insert into public.profiles (id, email, role)
  values (promote_admin.user_id, v_email, 'admin')
  on conflict (id) do update set role = 'admin', email = excluded.email;
end;
$$;
comment on function public.promote_admin(uuid) is
  'Setup: makes this auth user the admin. Refuses an account whose address is not confirmed. service_role only.';

-- The same by address, for a person at the SQL editor. Same name and argument as 010, so old notes and
-- scripts keep working; it now looks at auth.users and raises instead of leaving a notice.
create or replace function public.promote_admin(email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  select array_agg(u.id) into v_ids
    from auth.users u
   where lower(u.email) = lower(btrim(promote_admin.email))
     and u.email_confirmed_at is not null;
  if coalesce(cardinality(v_ids), 0) <> 1 then
    raise exception 'promote_admin: % confirmed accounts with this address, need exactly 1',
      coalesce(cardinality(v_ids), 0) using errcode = 'P0002';
  end if;
  perform public.promote_admin(v_ids[1]);
end;
$$;
comment on function public.promote_admin(text) is
  'Makes the one confirmed auth user with this address the admin. service_role only.';

revoke all on function public.promote_admin(uuid) from public, anon, authenticated;
revoke all on function public.promote_admin(text) from public, anon, authenticated;
grant execute on function public.promote_admin(uuid) to service_role;
grant execute on function public.promote_admin(text) to service_role;

-- profiles.email is unique, so a stale one would also stop the next account with that address from
-- signing up.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles p set email = new.email where p.id = new.id;
  return null;
exception when unique_violation then
  raise warning 'handle_user_email_change: another profile already has the new address of user %', new.id;
  return null;
end;
$$;
comment on function public.handle_user_email_change() is
  'AFTER UPDATE OF email on auth.users: public.profiles.email follows it.';
revoke all on function public.handle_user_email_change() from public, anon, authenticated, service_role;

-- Not drop-and-create: auth.users belongs to supabase_auth_admin, so `postgres` may add a trigger to it
-- but not always drop one.
do $trigger$
begin
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_email_changed') then
    create trigger on_auth_user_email_changed
      after update of email on auth.users
      for each row
      when (new.email is not null and new.email is distinct from old.email)
      execute function public.handle_user_email_change();
  end if;
end $trigger$;

update public.profiles p
   set email = u.email
  from auth.users u
 where u.id = p.id and u.email is not null and u.email <> p.email
   and not exists (select 1 from public.profiles o where o.email = u.email and o.id <> p.id);

-- 4. The grants 003-035 and 090 left to the platform's defaults --------------------------------------
-- RLS decides the rows (admin_all needs is_admin()); a grant only lets the role ask. The lists are what
-- the older projects have, without TRUNCATE. Tables made later say their own grants in their own files.
do $grants$
declare
  t text;
begin
  foreach t in array array[
    'agents', 'app_settings', 'approvals', 'archive_purge_queue', 'atlas_decisions', 'board_projects',
    'boards', 'profiles', 'project_edges', 'project_links', 'project_notes', 'project_repos',
    'project_tags', 'projects', 'regions', 'share_links', 'tags', 'task_attachments', 'task_events', 'tasks'
  ] loop
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
  end loop;
end $grants$;
-- api_keys: 039 took writing away from the service role (it may only touch last_used_at).
grant select, insert, update, delete on public.api_keys to authenticated;
grant select on public.api_keys to service_role;
-- mail_accounts: 090 grants the signed-in admin column by column; server code reads and writes the row.
grant select, insert, update, delete on public.mail_accounts to service_role;
grant select on public.project_stats to authenticated, service_role;

-- 5. Defaults that one forgotten line would turn into a hole ------------------------------------------
-- 012 revoked EXECUTE on new functions from anon only. PUBLIC has it from Postgres itself, and a revoke
-- limited to a schema cannot remove that one, so the first statement names no schema.
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
-- TRUNCATE ignores row level security. No Supabase API issues it.
alter default privileges in schema public revoke truncate on tables from anon, authenticated;
do $truncate$
declare
  r record;
begin
  -- Own tables only: after the hardening script audit_log belongs to supabase_admin and is closed already.
  for r in select c.oid::regclass as rel
             from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v')
              and pg_get_userbyid(c.relowner) = current_user
  loop
    execute format('revoke truncate on %s from public, anon, authenticated', r.rel);
  end loop;
end $truncate$;

-- 6a. pg_cron and its two jobs ------------------------------------------------------------------------
do $cron$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      execute 'create extension pg_cron with schema pg_catalog';
    exception when others then
      raise notice 'pg_cron is not available (%); finished tasks are still archived by /api/cron/archive', sqlstate;
      return;
    end;
  end if;

  -- By name, whoever scheduled it: cron.schedule() upserts per user and could add a second job.
  if not exists (select 1 from cron.job where jobname = 'torrelume-archive-daily') then
    perform cron.schedule('torrelume-archive-daily', '15 3 * * *', $job$select public.archive_done_tasks()$job$);
  end if;
  if not exists (select 1 from cron.job where jobname = 'torrelume-mandates-expire') then
    perform cron.schedule('torrelume-mandates-expire', '7 * * * *', $job$select public.expire_mandates()$job$);
  end if;
end $cron$;

-- 6b. The three private buckets -----------------------------------------------------------------------
-- Same values as 017 and 109. An existing bucket keeps its limits; it only loses `public`, which none
-- of the three may have (020: the app signs every address it hands out).
do $storage$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise notice 'storage: schema not present; start the storage service and run the migration job again';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values
    ('project-covers', 'project-covers', false, 10485760, array['image/*']),
    ('task-media',     'task-media',     false, 10485760, array['image/*','application/pdf','text/*']),
    ('mail-outbox',    'mail-outbox',    false, 33554432, array['message/rfc822'])
  on conflict (id) do update set public = false where storage.buckets.public;

  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                    and policyname = 'torrelume_admin_project_covers') then
    create policy torrelume_admin_project_covers on storage.objects
      for all to authenticated
      using      (bucket_id = 'project-covers' and public.is_admin())
      with check (bucket_id = 'project-covers' and public.is_admin());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                    and policyname = 'torrelume_admin_task_media') then
    create policy torrelume_admin_task_media on storage.objects
      for all to authenticated
      using      (bucket_id = 'task-media' and public.is_admin())
      with check (bucket_id = 'task-media' and public.is_admin());
  end if;
end $storage$;
