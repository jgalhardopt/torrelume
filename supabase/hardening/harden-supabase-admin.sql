-- Hardening that a migration cannot do · docs/01-DATA-MODEL.md
--
-- Run as **supabase_admin**, never from a migration: it changes objects `postgres` does not own.
-- Idempotent, and it REPAIRS: whatever it finds open (a restore, an extension update, a hand edit)
-- it puts back, then torrelume_guard.check_hardening() verifies the result and fails the whole file if
-- anything is still open. Works on a database without migrations 037–042 too (pg_net only; the
-- audit_log parts step aside with a warning).
--
--   throwaway Postgres:  npm run test:db (migrations, this file and the pgTAP suite)
--   Docker stack:        runs it by itself after the migrations (docker/migrate.sh)
--   your own Postgres:   psql -X -v ON_ERROR_STOP=1 -U supabase_admin -d postgres \
--                          -f supabase/hardening/harden-supabase-admin.sql
--
-- A Supabase cloud project gives nobody supabase_admin, so it cannot run there.
--
-- Re-run after: every apply of 037–042 (or any migration that touches their grants), every restore,
-- every Postgres image upgrade and every `ALTER EXTENSION pg_net UPDATE` (the platform's
-- issue_pg_net_access event trigger re-grants).
--
-- 1  pg_net. The image grants PUBLIC USAGE on `net`, EXECUTE on every net function and ALL on the
--    request queue/responses. Any login could make the database send HTTP (e.g. SQL to an
--    unauthenticated supabase-meta, run as postgres) or read queued requests (X-Torrelume-Secret). After
--    this only postgres (the Atlas definer functions) and supabase_functions_admin keep pg_net.
-- 1b Database `_supabase`: torrelume_sentinel and torrelume_gateway cannot CONNECT.
--    The image's init file (97-_supabase.sql) creates it `WITH OWNER $POSTGRES_USER` (supabase_admin
--    in this image) and no ACL, so PUBLIC has CONNECT + TEMPORARY like on any new database: revoking
--    from the two roles alone would change nothing. Its users are the platform's analytics (Logflare,
--    schema _analytics) and pooler (Supavisor, schema _supavisor), both as supabase_admin; the Docker
--    stack here runs neither. So PUBLIC loses CONNECT + TEMPORARY and supabase_admin gets them
--    explicitly. That cannot break a platform service: supabase_admin is the owner and a superuser
--    (CONNECT is never checked for a superuser), and nothing else has a reason to be there. A role
--    that ever needs it gets its GRANT here.
-- 2  torrelume_guard: a schema postgres does not own, holding check_hardening() and the event-trigger
--    functions.
-- 3  audit_log: supabase_admin owns the table, its sequence, both trigger functions and the two
--    enum types its columns use (renaming an enum label rewrites every stored row; dropping the
--    type drops the column). postgres keeps exactly SELECT + INSERT. Both triggers ENABLE ALWAYS
--    (a data-only restore with --disable-triggers leaves them at plain ENABLE).
-- 4  The grants of 037–042, re-asserted. A full pg_restore brings Supabase's default ACLs back (anon
--    could run append_audit); this puts the migrations' grants back. **This section mirrors
--    037–042: a later migration that changes one of these grants changes it here in the same commit**
--    (the pgTAP suite runs after this script, so a mismatch fails a test).
-- 4b Public functions: PUBLIC, anon and authenticated execute nothing in schema public except the
--    allowlist in torrelume_guard.public_execute_allowed(): pg_trgm and, for authenticated, is_admin(),
--    mint_mandate_key, kill_switch, mandate_resume, sentinel_event_resolve, mandate_bind_gateway_key,
--    global_keys_resume, mandate_rotate_key, mandate_set_budget, the mail account and grant functions,
--    mail_rules_reorder and the access rules of ADR-0032. The repair revokes anything else, so a restore with Supabase's default
--    ACLs, a migration that forgets its REVOKE or a hand GRANT is closed again by the next run, for
--    every function in public, 043+ included.
-- 5  Event triggers, ENABLE ALWAYS (replica mode must not skip them): no non-superuser may drop
--    audit_log or anything of it (columns, constraints, indexes, policies, triggers, sequence,
--    functions, types), drop or rename the schema holding it, or ALTER its two types. postgres owns
--    the database and so schema public, and a schema owner may otherwise drop anything in it.
-- 6  The planner's samples (migration 166): audit_log, which postgres no longer owns, keeps none
--    either, and the ones taken before are dropped. A row estimate that is made from them would tell
--    somebody who may not read a table what is in it.
--
-- Before you give torrelume_gateway or torrelume_sentinel a password, run
-- `select torrelume_guard.check_hardening();` and stop on an error: it fails while one of them has
-- has_function_privilege(<role>, 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute').
--
-- The sentinel runs check_hardening() itself, so its hardening rule and this file cannot disagree:
-- torrelume_sentinel gets USAGE on schema torrelume_guard and EXECUTE on that one function, nothing else
-- there. check_hardening() is SECURITY DEFINER (owner supabase_admin) and read-only: no arguments,
-- `search_path = ''`, it only reads the catalogue and raises; as invoker the sentinel could not even
-- resolve net.http_post (no USAGE on schema net, which is the point).
--
-- Emergency (a migration that must drop or alter something guarded), as supabase_admin:
--   alter event trigger torrelume_protect_audit_log_drop disable;
--   alter event trigger torrelume_protect_audit_log_schema disable;
-- or, for one superuser session only:  set event_triggers = off;
-- Re-running this file re-enables both.

\set ON_ERROR_STOP 1
set client_min_messages = warning;
begin;

do $$
begin
  if current_user <> 'supabase_admin' then
    raise exception 'harden-supabase-admin.sql must run as supabase_admin, not %', current_user;
  end if;
end $$;

-- 1. pg_net only for the roles that use it ----------------------------------------------------------
revoke all on schema net from public, anon, authenticated, service_role;
revoke all on all functions in schema net from public, anon, authenticated, service_role;
revoke all on all tables    in schema net from public, anon, authenticated, service_role;
revoke all on all sequences in schema net from public, anon, authenticated, service_role;
do $$
begin
  -- The two service roles exist only once 037 is applied.
  if exists (select 1 from pg_roles where rolname = 'torrelume_sentinel') then
    execute 'revoke all on schema net from torrelume_sentinel, torrelume_gateway';
    execute 'revoke all on all functions in schema net from torrelume_sentinel, torrelume_gateway';
    execute 'revoke all on all tables in schema net from torrelume_sentinel, torrelume_gateway';
    execute 'revoke all on all sequences in schema net from torrelume_sentinel, torrelume_gateway';
  end if;
end $$;

grant usage on schema net to postgres, supabase_functions_admin;
grant execute on function
  net.http_get(text, jsonb, jsonb, integer),
  net.http_post(text, jsonb, jsonb, jsonb, integer),
  net.http_delete(text, jsonb, jsonb, integer, jsonb),
  net.wake(),
  net._urlencode_string(varchar),
  net._encode_url_with_params_array(text, text[])
  to postgres, supabase_functions_admin;
grant select, insert on net.http_request_queue to postgres, supabase_functions_admin;
grant usage on sequence net.http_request_queue_id_seq to postgres, supabase_functions_admin;
grant select on net._http_response to postgres;

-- 1b. database _supabase: no CONNECT for PUBLIC (so none for the service roles), supabase_admin only --
do $$
begin
  if exists (select 1 from pg_catalog.pg_database where datname = '_supabase') then
    revoke all on database _supabase from public;
    if exists (select 1 from pg_catalog.pg_roles where rolname = 'torrelume_sentinel') then
      execute 'revoke all on database _supabase from torrelume_sentinel, torrelume_gateway';
    end if;
    grant connect, temporary on database _supabase to supabase_admin;
  end if;
end $$;

-- 2. torrelume_guard -------------------------------------------------------------------------------------
create schema if not exists torrelume_guard authorization supabase_admin;
alter schema torrelume_guard owner to supabase_admin;
revoke all on schema torrelume_guard from public;
comment on schema torrelume_guard is
  'check_hardening() and the event-trigger functions protecting audit_log (supabase/hardening/harden-supabase-admin.sql). supabase_admin only.';

-- 4b. Which functions in schema public PUBLIC, anon and authenticated may execute. Built from what
-- the app needs (grep -rn '.rpc(' src): guests and share links have no RPC of their own (the share
-- routes use the service-role client), so the list is what runs as the caller inside the database and
-- what the app calls in the owner's own signed-in session. Each of those functions checks is_admin()
-- itself and audits every call, unless noted:
--   * extension pg_trgm (20260918000032 put it in public): operators and index support used by
--     search, created by the extension with EXECUTE for PUBLIC;
--   * public.is_admin() for authenticated: every RLS policy calls it as the signed-in user (000006);
--   * public.mint_mandate_key(uuid, text) for authenticated: creating a mandate's key (042);
--   * public.kill_switch(text) for authenticated: "Stop everything", src/actions/sentinel.ts
--     (051). Without this entry the repair would revoke the grant 051 makes and the kill switch
--     would fail;
--   * public.mandate_resume(uuid, text) and public.sentinel_event_resolve(bigint, text) for
--     authenticated: "Resume" and "Mark resolved" on the Sentinel page (071);
--   * public.mandate_bind_gateway_key(uuid, text) for authenticated: creating an api mandate (and
--     "New key" / resume / extend repairing one) binds the LLM gateway's virtual-key id (073);
--   * public.global_keys_resume(text) for authenticated: resumes the global keys that "Stop
--     everything" suspended (080);
--   * public.mandate_rotate_key(uuid, text) for authenticated: "New key" revokes the mandate's old
--     keys and mints one (081);
--   * public.mandate_set_budget(uuid, numeric, numeric, integer, text) for authenticated: "Edit
--     budget" on an api mandate (086);
--   * public.mail_account_set_atlas_access(uuid, boolean), public.mail_grant_decide(uuid, boolean,
--     integer, mail_grant_scope), public.mail_grant_open(uuid[], mail_grant_scope, integer, text) and
--     public.mail_grant_close(uuid) for authenticated: the owner allows an account for Atlas and
--     opens, decides and closes Atlas's mail windows (ADR-0026, 102);
--   * public.mail_rules_reorder(uuid[]) for authenticated: the order of the mail rules in one statement
--     (151). SECURITY INVOKER, so the admin_all policy decides; anybody else changes no row.
--   * what decides or shows the access of the people the owner invited, for authenticated (ADR-0032, 160 and
--     161): is_member(), my_projects(), my_tasks(), my_contacts(), my_organizations(), my_new_contact(),
--     my_new_organization() and sees_every_project(), which the member policies call as the signed-in user, so without them every read
--     fails, the owner's too; my_access() and agent_names() for the screens; person_task_event() for comments;
--     may_write_task() before the server touches a task's files (165).
--     None checks is_admin(): each answers for the caller only, and nothing for somebody without access;
--   * public.atlas_money_access(boolean) for authenticated: the owner lets Atlas read money, or stops it (163);
--   * public.person_admit(uuid, text) and public.person_close(uuid, uuid) for authenticated: the owner lets a
--     person in and ends their access (164).
-- Add to the list in this file, nowhere else.
create or replace function torrelume_guard.public_execute_allowed(p_fn oid, p_role text)
returns boolean
language sql
stable
set search_path = ''
as $fn$
  select coalesce(
    exists (select 1 from pg_catalog.pg_depend d
              join pg_catalog.pg_extension e on e.oid = d.refobjid
             where d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass and d.objid = p_fn
               and d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass and d.deptype = 'e'
               and e.extname = 'pg_trgm')
    or (p_role = 'authenticated'
        and p_fn in (pg_catalog.to_regprocedure('public.is_admin()'),
                     pg_catalog.to_regprocedure('public.mint_mandate_key(uuid, text)'),
                     pg_catalog.to_regprocedure('public.kill_switch(text)'),
                     pg_catalog.to_regprocedure('public.mandate_resume(uuid, text)'),
                     pg_catalog.to_regprocedure('public.sentinel_event_resolve(bigint, text)'),
                     pg_catalog.to_regprocedure('public.mandate_bind_gateway_key(uuid, text)'),
                     pg_catalog.to_regprocedure('public.global_keys_resume(text)'),
                     pg_catalog.to_regprocedure('public.mandate_rotate_key(uuid, text)'),
                     pg_catalog.to_regprocedure('public.mandate_set_budget(uuid, numeric, numeric, integer, text)'),
                     pg_catalog.to_regprocedure('public.mail_account_set_atlas_access(uuid, boolean)'),
                     pg_catalog.to_regprocedure('public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope)'),
                     pg_catalog.to_regprocedure('public.mail_grant_open(uuid[], public.mail_grant_scope, integer, text)'),
                     pg_catalog.to_regprocedure('public.mail_grant_close(uuid)'),
                     pg_catalog.to_regprocedure('public.mail_rules_reorder(uuid[])'),
                     pg_catalog.to_regprocedure('public.is_member()'),
                     pg_catalog.to_regprocedure('public.my_projects(public.access_part, public.access_level)'),
                     pg_catalog.to_regprocedure('public.my_tasks(public.access_level)'),
                     pg_catalog.to_regprocedure('public.my_contacts(public.access_level)'),
                     pg_catalog.to_regprocedure('public.my_organizations(public.access_level)'),
                     pg_catalog.to_regprocedure('public.my_new_contact(uuid, text, timestamptz)'),
                     pg_catalog.to_regprocedure('public.my_new_organization(uuid, text, timestamptz)'),
                     pg_catalog.to_regprocedure('public.sees_every_project()'),
                     pg_catalog.to_regprocedure('public.my_access()'),
                     pg_catalog.to_regprocedure('public.agent_names()'),
                     pg_catalog.to_regprocedure('public.person_task_event(uuid, text, jsonb)'),
                     pg_catalog.to_regprocedure('public.atlas_money_access(boolean)'),
                     pg_catalog.to_regprocedure('public.person_admit(uuid, text)'),
                     pg_catalog.to_regprocedure('public.person_close(uuid, uuid)'),
                     pg_catalog.to_regprocedure('public.may_write_task(uuid)'),
                     pg_catalog.to_regprocedure('public.person_new_contact(uuid, text, text, text[], text[], text, boolean)'))),
    false);
$fn$;
revoke all on function torrelume_guard.public_execute_allowed(oid, text) from public;

-- Every (function, role) in schema public that PUBLIC, anon or authenticated may execute against
-- the allowlist. `public` is the PUBLIC pseudo-role.
create or replace function torrelume_guard.public_execute_violations()
returns table (fn pg_catalog.regprocedure, grantee text)
language sql
stable
set search_path = ''
as $fn$
  select p.oid::pg_catalog.regprocedure, r.role
    from pg_catalog.pg_proc p
   cross join (values ('public'), ('anon'), ('authenticated')) as r(role)
   where p.pronamespace = 'public'::pg_catalog.regnamespace
     and (r.role = 'public' or exists (select 1 from pg_catalog.pg_roles x where x.rolname = r.role))
     and pg_catalog.has_function_privilege(r.role, p.oid, 'EXECUTE')
     and not torrelume_guard.public_execute_allowed(p.oid, r.role)
   order by 1, 2;
$fn$;
revoke all on function torrelume_guard.public_execute_violations() from public;

-- The repair: revokes every grant outside the allowlist (PUBLIC first, since anon and authenticated
-- inherit from it, then direct grants) and returns how many it revoked; 0 on a clean database.
create or replace function torrelume_guard.repair_public_execute()
returns integer
language plpgsql
set search_path = ''
as $fn$
declare
  v       record;
  v_count integer := 0;
  v_left  text;
begin
  for v in select * from torrelume_guard.public_execute_violations() where grantee = 'public' loop
    execute pg_catalog.format('revoke execute on function %s from public', v.fn);
    v_count := v_count + 1;
  end loop;
  for v in select * from torrelume_guard.public_execute_violations() where grantee <> 'public' loop
    execute pg_catalog.format('revoke execute on function %s from %I', v.fn, v.grantee);
    v_count := v_count + 1;
  end loop;
  select pg_catalog.string_agg(x.fn || ' to ' || x.grantee, ', ') into v_left
    from torrelume_guard.public_execute_violations() x;
  if v_left is not null then
    raise exception 'hardening: could not revoke EXECUTE on %', v_left using errcode = '42501';
  end if;
  return v_count;
end;
$fn$;
revoke all on function torrelume_guard.repair_public_execute() from public;

-- Raises 42501 'hardening: …' on the first open state it finds; returns 'ok' otherwise. Every
-- object it names is looked up with to_reg*(), so it also runs on a database without 037–042.
create or replace function torrelume_guard.check_hardening()
returns text
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  r       text;
  v_rel   regclass;
  v_acl   text[];
  v_want  text[] := array['authenticated=SELECT', 'torrelume_sentinel=SELECT', 'postgres=INSERT',
                          'postgres=SELECT', 'service_role=SELECT'];
  v_fn    text;
begin
  -- 1. pg_net: PUBLIC, the API roles and the two service roles reach none of it.
  foreach r in array array['public', 'anon', 'authenticated', 'service_role',
                           'torrelume_sentinel', 'torrelume_gateway'] loop
    if r <> 'public' and not exists (select 1 from pg_catalog.pg_roles where rolname = r) then
      continue;
    end if;
    if pg_catalog.has_schema_privilege(r, 'net', 'USAGE')
       or exists (select 1 from pg_catalog.pg_proc p
                   where p.pronamespace = 'net'::regnamespace
                     and pg_catalog.has_function_privilege(r, p.oid, 'EXECUTE'))
       -- CASE, not AND: the planner may evaluate the privilege call on rows of another relkind.
       or exists (select 1 from pg_catalog.pg_class c
                   where c.relnamespace = 'net'::regnamespace
                     and case when c.relkind in ('r', 'p', 'v')
                              then pg_catalog.has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                              when c.relkind = 'S'
                              then pg_catalog.has_sequence_privilege(r, c.oid, 'USAGE,SELECT,UPDATE')
                              else false end) then
      raise exception 'hardening: pg_net is reachable by %', r using errcode = '42501';
    end if;
  end loop;
  if not pg_catalog.has_function_privilege('postgres', 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'EXECUTE') then
    raise exception 'hardening: postgres lost net.http_post (the Atlas trigger would stop)' using errcode = '42501';
  end if;

  -- 1b. database _supabase (when present): PUBLIC and the two service roles cannot CONNECT.
  if exists (select 1 from pg_catalog.pg_database where datname = '_supabase') then
    foreach r in array array['public', 'torrelume_sentinel', 'torrelume_gateway'] loop
      if r <> 'public' and not exists (select 1 from pg_catalog.pg_roles where rolname = r) then
        continue;
      end if;
      if pg_catalog.has_database_privilege(r, '_supabase', 'CONNECT') then
        raise exception 'hardening: % can connect to database _supabase', r using errcode = '42501';
      end if;
    end loop;
  end if;

  -- 2. the guards: both present, ALWAYS, owned by supabase_admin.
  if (select count(*) from pg_catalog.pg_event_trigger e
       where e.evtname in ('torrelume_protect_audit_log_drop', 'torrelume_protect_audit_log_schema')
         and e.evtenabled = 'A'
         and pg_catalog.pg_get_userbyid(e.evtowner) = 'supabase_admin') <> 2 then
    raise exception 'hardening: the audit_log event triggers are missing, not ALWAYS or not supabase_admin''s'
      using errcode = '42501';
  end if;

  -- 3. audit_log, when present.
  v_rel := pg_catalog.to_regclass('public.audit_log');
  if v_rel is null then
    return 'ok (no audit_log yet)';
  end if;
  if pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = v_rel)) <> 'supabase_admin'
     or pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class
                                     where oid = pg_catalog.to_regclass('public.audit_log_id_seq'))) <> 'supabase_admin' then
    raise exception 'hardening: audit_log or its sequence is not owned by supabase_admin' using errcode = '42501';
  end if;
  foreach v_fn in array array['public.audit_log_refuse_change()', 'public.audit_log_guard_insert()'] loop
    if pg_catalog.to_regprocedure(v_fn) is null
       or pg_catalog.pg_get_userbyid((select proowner from pg_catalog.pg_proc
                                       where oid = pg_catalog.to_regprocedure(v_fn))) <> 'supabase_admin' then
      raise exception 'hardening: % is missing or not owned by supabase_admin', v_fn using errcode = '42501';
    end if;
  end loop;
  if exists (select 1 from pg_catalog.pg_type t
              where t.oid in (pg_catalog.to_regtype('public.audit_actor_kind'), pg_catalog.to_regtype('public.audit_outcome'))
                and pg_catalog.pg_get_userbyid(t.typowner) <> 'supabase_admin')
     or pg_catalog.to_regtype('public.audit_actor_kind') is null
     or pg_catalog.to_regtype('public.audit_outcome') is null then
    raise exception 'hardening: the audit_log enum types are not owned by supabase_admin' using errcode = '42501';
  end if;
  -- The ACL, exactly (owner excluded).
  select coalesce(pg_catalog.array_agg(g.entry order by g.entry), '{}')
    into v_acl
    from (select distinct
                 case when a.grantee = 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee)::text end
                 || '=' || a.privilege_type as entry
            from pg_catalog.pg_class c, pg_catalog.aclexplode(c.relacl) a
           where c.oid = v_rel and a.grantee <> c.relowner) g;
  -- Sorted the same way: the public export gives the roles another name, so another place in the list.
  select pg_catalog.array_agg(w.entry order by w.entry) into v_want from pg_catalog.unnest(v_want) as w(entry);
  if v_acl is distinct from v_want then
    raise exception 'hardening: audit_log ACL is % (want %)', v_acl, v_want using errcode = '42501';
  end if;
  -- Column-level grants do not show in relacl: nobody but postgres may write any column.
  foreach r in array array['public', 'anon', 'authenticated', 'service_role', 'torrelume_sentinel', 'torrelume_gateway'] loop
    if pg_catalog.has_any_column_privilege(r, v_rel, 'INSERT,UPDATE') then
      raise exception 'hardening: % can write a column of audit_log', r using errcode = '42501';
    end if;
  end loop;
  if (select count(*) from pg_catalog.pg_trigger t
       where t.tgrelid = v_rel and t.tgname in ('audit_log_append_only', 'audit_log_guard_insert')
         and t.tgenabled = 'A') <> 2 then
    raise exception 'hardening: an audit_log trigger is missing or not ENABLE ALWAYS' using errcode = '42501';
  end if;

  -- 4. what a full restore opens: PUBLIC, anon or authenticated reaching a function in public
  --    outside the allowlist (4b); service_role writing keys.
  select v.fn || ' to ' || v.grantee into v_fn from torrelume_guard.public_execute_violations() v limit 1;
  if v_fn is not null then
    raise exception 'hardening: % is executable outside the allowlist (default ACLs after a restore, or a missing REVOKE?)',
      v_fn using errcode = '42501';
  end if;
  if pg_catalog.has_table_privilege('service_role', 'public.api_keys', 'INSERT,UPDATE,DELETE,TRUNCATE') then
    raise exception 'hardening: service_role can write api_keys' using errcode = '42501';
  end if;
  return 'ok';
end;
$fn$;
revoke all on function torrelume_guard.check_hardening() from public;
-- The sentinel asks for this verdict (header). Only once 037 has made the role.
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'torrelume_sentinel') then
    revoke all on all functions in schema torrelume_guard from torrelume_sentinel;
    grant usage on schema torrelume_guard to torrelume_sentinel;
    grant execute on function torrelume_guard.check_hardening() to torrelume_sentinel;
  end if;
end $$;

-- 3. audit_log ---------------------------------------------------------------------------------------
do $$
begin
  if pg_catalog.to_regclass('public.audit_log') is null then
    -- warning, not notice: the file runs with client_min_messages = warning.
    raise warning 'harden: public.audit_log not present (migrations 037–042 not applied); pg_net only, audit_log parts skipped';
    return;
  end if;
  alter table public.audit_log owner to supabase_admin;            -- moves audit_log_id_seq too
  alter function public.audit_log_refuse_change() owner to supabase_admin;
  alter function public.audit_log_guard_insert() owner to supabase_admin;
  alter type public.audit_actor_kind owner to supabase_admin;
  alter type public.audit_outcome owner to supabase_admin;

  -- The complete ACL, from scratch.
  revoke all on public.audit_log from public, anon, authenticated, service_role, postgres,
                                     torrelume_sentinel, torrelume_gateway;
  grant select on public.audit_log to authenticated, service_role, torrelume_sentinel;
  grant select, insert on public.audit_log to postgres;
  revoke all on sequence public.audit_log_id_seq from public, anon, authenticated, service_role, postgres,
                                                      torrelume_sentinel, torrelume_gateway;
  revoke all on function public.audit_log_refuse_change() from public, anon, authenticated, service_role, postgres;
  revoke all on function public.audit_log_guard_insert()  from public, anon, authenticated, service_role, postgres;

  alter table public.audit_log enable row level security;
  alter table public.audit_log enable always trigger audit_log_append_only;
  alter table public.audit_log enable always trigger audit_log_guard_insert;
end $$;

-- 4. the grants of 037–042 ------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  if pg_catalog.to_regclass('public.mandates') is null then
    return;
  end if;

  grant usage on schema public to torrelume_sentinel, torrelume_gateway;

  -- Tables: nothing for anyone, then exactly what the migrations grant.
  foreach t in array array['mandates', 'mandate_templates', 'usage_ledger', 'sentinel_events',
                           'reports', 'project_phase_history'] loop
    execute format('revoke all on public.%I from public, anon, authenticated, service_role, torrelume_sentinel, torrelume_gateway', t);
    execute format('alter table public.%I enable row level security', t);
  end loop;
  grant select, insert, update on public.mandates to authenticated;
  grant select on public.mandates to service_role, torrelume_sentinel;
  grant select, update on public.mandate_templates to authenticated;
  grant select on public.mandate_templates to service_role;
  grant select on public.usage_ledger to authenticated, service_role, torrelume_sentinel;
  grant select on public.sentinel_events to authenticated, service_role, torrelume_sentinel;
  grant insert (rule, severity, subject_mandate_id, subject_agent_id, subject_project_id,
                detail, action_taken, notified_at) on public.sentinel_events to torrelume_sentinel;
  grant update (resolved_at) on public.sentinel_events to authenticated;
  grant select, insert, update, delete on public.reports to authenticated;
  grant select on public.reports to service_role;
  grant select on public.project_phase_history to authenticated, service_role;

  foreach t in array array['usage_ledger_id_seq', 'sentinel_events_id_seq', 'project_phase_history_id_seq'] loop
    execute format('revoke all on sequence public.%I from public, anon, authenticated, service_role, torrelume_sentinel, torrelume_gateway', t);
  end loop;

  -- api_keys (older table): only the narrowing 039 made, plus nothing for the two service roles.
  revoke all on public.api_keys from public, anon, torrelume_sentinel, torrelume_gateway;
  revoke insert, update, delete, truncate on public.api_keys from service_role;
  grant update (last_used_at) on public.api_keys to service_role;

  -- Functions: nobody, then exactly the callers 042 names.
  foreach t in array array[
    'public.mandate_authorize(text, public.mandate_capability, uuid)',
    'public.mint_mandate_key(uuid, text)',
    'public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)',
    'public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)',
    'public.sentinel_pause_mandate(uuid, text)',
    'public.sentinel_revoke_mandate(uuid, text)',
    'public.agent_set_phase(text, uuid, public.project_phase, text, text, text)',
    'public.mandate_spend(uuid, text)',
    'public.expire_mandates()',
    'public.mandates_before_write()', 'public.mandates_after_write()',
    'public.api_keys_write_once()', 'public.api_keys_mandate_keys_minted()',
    'public.projects_phase_stamp()', 'public.projects_phase_history()'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role, torrelume_sentinel, torrelume_gateway', t);
  end loop;
  grant execute on function public.mint_mandate_key(uuid, text) to authenticated;
  -- Migration 051: record_usage is the ledger puller's alone; the sentinel never writes it.
  grant execute on function public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)
    to torrelume_gateway;
  grant execute on function public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)
    to service_role;
  grant execute on function public.sentinel_pause_mandate(uuid, text)  to torrelume_sentinel;
  grant execute on function public.sentinel_revoke_mandate(uuid, text) to torrelume_sentinel;
  grant execute on function public.agent_set_phase(text, uuid, public.project_phase, text, text, text) to service_role;
  grant execute on function public.mandate_spend(uuid, text) to service_role, torrelume_gateway, torrelume_sentinel;
  grant execute on function public.expire_mandates() to service_role;
end $$;

-- 4b. public functions: PUBLIC, anon and authenticated only per the allowlist ---------------------------
select torrelume_guard.repair_public_execute() as public_execute_revoked;

-- 5. event triggers, ALWAYS ------------------------------------------------------------------------------
create or replace function torrelume_guard.protect_audit_log_drop()
returns event_trigger
language plpgsql
set search_path = ''
as $fn$
declare
  r record;
begin
  if (select rolsuper from pg_catalog.pg_roles where rolname = current_user) then
    return;
  end if;
  for r in select * from pg_catalog.pg_event_trigger_dropped_objects() loop
    if pg_catalog.starts_with(r.object_identity, 'public.audit_log')            -- table, sequence, indexes, functions
       or pg_catalog.starts_with(r.object_identity, 'public.audit_actor_kind')  -- the two enum types (and their arrays)
       or pg_catalog.starts_with(r.object_identity, 'public.audit_outcome')
       or pg_catalog.starts_with(r.object_identity, 'torrelume_guard.')
       or r.object_identity in ('public', 'torrelume_guard')
       or (r.address_names[1] = 'public' and r.address_names[2] = 'audit_log')  -- columns, constraints, policies, triggers, rules
    then
      raise exception 'torrelume_guard: % % is protected (audit log); only a superuser may drop it',
        r.object_type, r.object_identity using errcode = '42501';
    end if;
  end loop;
end;
$fn$;

create or replace function torrelume_guard.protect_audit_log_schema()
returns event_trigger
language plpgsql
set search_path = ''
as $fn$
declare
  r record;
begin
  if (select rolsuper from pg_catalog.pg_roles where rolname = current_user) then
    return;
  end if;
  for r in select * from pg_catalog.pg_event_trigger_ddl_commands() loop
    if r.command_tag = 'ALTER SCHEMA'
       and exists (select 1 from pg_catalog.pg_class c where c.relnamespace = r.objid and c.relname = 'audit_log') then
      raise exception 'torrelume_guard: the schema holding audit_log cannot be altered; only a superuser may'
        using errcode = '42501';
    end if;
    if r.command_tag = 'ALTER TYPE'
       and r.objid in (pg_catalog.to_regtype('public.audit_actor_kind'), pg_catalog.to_regtype('public.audit_outcome'),
                       pg_catalog.to_regtype('public.audit_actor_kind[]'), pg_catalog.to_regtype('public.audit_outcome[]')) then
      raise exception 'torrelume_guard: % is an audit_log column type and cannot be altered; only a superuser may',
        r.object_identity using errcode = '42501';
    end if;
  end loop;
end;
$fn$;

revoke all on function torrelume_guard.protect_audit_log_drop()   from public;
revoke all on function torrelume_guard.protect_audit_log_schema() from public;

drop event trigger if exists torrelume_protect_audit_log_drop;
create event trigger torrelume_protect_audit_log_drop on sql_drop
  execute function torrelume_guard.protect_audit_log_drop();
alter event trigger torrelume_protect_audit_log_drop enable always;

drop event trigger if exists torrelume_protect_audit_log_schema;
create event trigger torrelume_protect_audit_log_schema on ddl_command_end when tag in ('ALTER SCHEMA', 'ALTER TYPE')
  execute function torrelume_guard.protect_audit_log_schema();
alter event trigger torrelume_protect_audit_log_schema enable always;

-- 6. no samples for the planner ------------------------------------------------------------------------------------
do $$
declare
  v_column text;
  v_index  text;
begin
  if pg_catalog.to_regclass('public.audit_log') is not null then
    for v_column in select a.attname from pg_catalog.pg_attribute a
                     where a.attrelid = 'public.audit_log'::regclass and a.attnum > 0 and not a.attisdropped loop
      execute format('alter table public.audit_log alter column %I set statistics 0', v_column);
    end loop;
  end if;
  -- What an index works out from a column is sampled too (migration 166 does this for the indexes it owns).
  for v_index in
    select format('alter index public.%I alter column %s set statistics 0', i.relname, a.attnum)
      from pg_catalog.pg_index x
      join pg_catalog.pg_class i on i.oid = x.indexrelid
      join pg_catalog.pg_class t on t.oid = x.indrelid
      join pg_catalog.pg_attribute a on a.attrelid = i.oid and a.attnum > 0
     where t.relnamespace = 'public'::regnamespace and t.relkind in ('r', 'p')
       and x.indkey[a.attnum - 1] = 0 and coalesce(a.attstattarget, -1) <> 0
  loop
    execute v_index;
  end loop;
  delete from pg_catalog.pg_statistic s
   using pg_catalog.pg_attribute a, pg_catalog.pg_class c
   where a.attrelid = s.starelid and a.attnum = s.staattnum and a.attstattarget = 0
     and c.oid = a.attrelid and c.relnamespace = 'public'::regnamespace;
end $$;

-- 7. verify --------------------------------------------------------------------------------------------
select torrelume_guard.check_hardening() as hardening;

commit;
