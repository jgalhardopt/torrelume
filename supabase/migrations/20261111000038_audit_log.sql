-- ADR-0021 D2 (choke point 2) and D4 · docs/01-DATA-MODEL.md §9.14.3
--
-- Agent workspace, part 2 of 6: the append-only audit log. Every torrelume call an agent makes through
-- the MCP server or the agent API is one row here, refused calls included; so are the
-- mandate changes (039 trigger), key mints and phase changes (042).
--
-- "Append-only for every role" is layered, so no single mistake opens it:
--
--   1. a BEFORE UPDATE OR DELETE OR TRUNCATE **statement** trigger that raises 42501. Statement level,
--      so it fires even when the statement would touch zero rows, and `ENABLE ALWAYS`, so
--      `session_replication_role = replica` (which Supabase lets `postgres` set) does not skip it.
--      It fires for service_role, the owner and superusers alike;
--   2. a BEFORE INSERT row trigger (also ALWAYS) that refuses a forged row: `occurred_at` more than
--      5 minutes away from now(), or an id above the identity sequence (`overriding system value`);
--   3. privileges: UPDATE, DELETE and TRUNCATE are revoked from everyone, `postgres` included;
--      nobody but the security-definer functions (owned by `postgres`) may INSERT;
--   4. RLS on, with SELECT-only policies (admin via is_admin(), the sentinel);
--   5. ownership: supabase/hardening/harden-supabase-admin.sql (run as `supabase_admin`, not from a
--      migration) makes `supabase_admin` the owner of the table, its sequence and both trigger
--      functions and leaves `postgres` INSERT + SELECT. Without that step `postgres`, as owner, could
--      `create or replace` the trigger function or re-grant itself DELETE while `tgenabled` stays 'A'.
--
-- Re-runnable: once the table belongs to someone else (hardened), every statement below needs
-- ownership, so the whole file is one block that steps aside with a notice. Re-run the hardening
-- script after any change here.
--
-- Restores: a script that TRUNCATEs every public table must skip this one; old rows go back with
-- `pg_restore --disable-triggers` as `supabase_admin` into a fresh database.
--
-- No foreign keys: the log must outlive the agents, mandates and projects it mentions, and an
-- `on delete set null` FK would itself be an UPDATE the trigger refuses.

do $audit$
declare
  v_owner name;
begin
  select pg_get_userbyid(c.relowner) into v_owner
    from pg_class c where c.oid = to_regclass('public.audit_log');
  if v_owner is not null and v_owner <> current_user then
    raise notice 'audit_log is owned by % (hardened); 038 needs ownership and steps aside — re-run supabase/hardening/harden-supabase-admin.sql after changing it', v_owner;
    return;
  end if;

  create table if not exists public.audit_log (
    id               bigint generated always as identity primary key,
    occurred_at      timestamptz not null default now(),
    actor_kind       public.audit_actor_kind not null,
    -- `api_keys.key_prefix`: `gsk_` + 4 chars, enough to name the key without being a credential.
    actor_key_prefix text check (actor_key_prefix is null or actor_key_prefix ~ '^gsk_[A-Za-z0-9_-]{4}$'),
    actor_mandate_id uuid,
    actor_agent_id   uuid,
    -- Dotted verb: `phase.set`, `mandate.key_mint`, `mcp.task_list`.
    action           text not null
      check (char_length(action) <= 64 and action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),
    -- What was acted on: `project:<uuid>`, `mandate:<uuid>`, `task:<uuid>`.
    resource         text check (resource is null or char_length(resource) between 1 and 200),
    project_id       uuid,
    outcome          public.audit_outcome not null,
    reason           text check (reason is null or char_length(reason) between 1 and 500),
    request_id       text check (request_id is null or char_length(request_id) between 1 and 128),
    ip               inet,
    metadata         jsonb not null default '{}'::jsonb
      check (jsonb_typeof(metadata) = 'object' and octet_length(metadata::text) <= 16384),
    -- An `agent` row may carry no key/mandate/agent at all: a refused call with an unknown key is
    -- still recorded, and there is nothing to name it by.
    constraint audit_log_refusal_has_reason check (outcome = 'allowed' or reason is not null)
  );

  comment on table public.audit_log is
    'Append-only record of every agent call (allowed or refused) and every mandate, key and phase change. UPDATE/DELETE/TRUNCATE refused for every role (trigger audit_log_append_only, ENABLE ALWAYS, plus privileges); forged inserts refused (audit_log_guard_insert). Owned by supabase_admin once hardened. Written only through security-definer functions. See ADR-0021 D2.';
  comment on column public.audit_log.actor_key_prefix is
    'api_keys.key_prefix of the calling key (gsk_ + 4 chars), never the key or its hash.';
  comment on column public.audit_log.actor_mandate_id is
    'Mandate of the calling key. Plain uuid, no FK: the log outlives what it mentions.';

  create index if not exists audit_log_occurred_idx on public.audit_log (occurred_at desc);
  -- The sentinel's rule for repeated calls outside the mandate (ADR-0021 D4) reads exactly this.
  create index if not exists audit_log_refused_idx
    on public.audit_log (actor_mandate_id, occurred_at desc) where outcome = 'refused';
  create index if not exists audit_log_mandate_idx
    on public.audit_log (actor_mandate_id, occurred_at desc) where actor_mandate_id is not null;
  create index if not exists audit_log_project_idx
    on public.audit_log (project_id, occurred_at desc) where project_id is not null;

  -- 1. no change to a written row -------------------------------------------------------------------
  create or replace function public.audit_log_refuse_change()
  returns trigger
  language plpgsql
  set search_path = ''
  as $fn$
  begin
    raise exception 'audit_log is append-only: % is refused for every role', tg_op
      using errcode = '42501',
            hint = 'Record a new row (public.append_audit) instead of changing an old one.';
  end;
  $fn$;

  comment on function public.audit_log_refuse_change() is
    'Statement trigger body for audit_log_append_only. Always raises 42501.';

  drop trigger if exists audit_log_append_only on public.audit_log;
  create trigger audit_log_append_only
    before update or delete or truncate on public.audit_log
    for each statement execute function public.audit_log_refuse_change();
  alter table public.audit_log enable always trigger audit_log_append_only;

  -- 2. no forged row ----------------------------------------------------------------------------------
  -- Every legitimate writer leaves occurred_at and id to their defaults, so a row whose time is more
  -- than 5 minutes from now() or whose id is above the identity sequence was supplied by hand.
  -- security definer: reading the sequence needs its owner's privilege.
  create or replace function public.audit_log_guard_insert()
  returns trigger
  language plpgsql
  security definer
  set search_path = ''
  as $fn$
  declare
    v_last bigint;
  begin
    if new.occurred_at < now() - interval '5 minutes' or new.occurred_at > now() + interval '5 minutes' then
      raise exception 'audit_log: occurred_at % is not now (rows are written with the database clock)',
        new.occurred_at using errcode = '42501';
    end if;
    select s.last_value into v_last from public.audit_log_id_seq s;
    if new.id > v_last then
      raise exception 'audit_log: id % is above the identity sequence (overriding system value)', new.id
        using errcode = '42501';
    end if;
    return new;
  end;
  $fn$;

  comment on function public.audit_log_guard_insert() is
    'BEFORE INSERT on audit_log (ENABLE ALWAYS): refuses occurred_at more than 5 minutes from now() and ids above the identity sequence.';

  drop trigger if exists audit_log_guard_insert on public.audit_log;
  create trigger audit_log_guard_insert
    before insert on public.audit_log
    for each row execute function public.audit_log_guard_insert();
  alter table public.audit_log enable always trigger audit_log_guard_insert;

  -- 3. privileges -----------------------------------------------------------------------------------
  -- Supabase's default privileges grant ALL on new public tables to anon, authenticated and
  -- service_role; take every one of them back, then give SELECT to the three readers.
  alter table public.audit_log enable row level security;

  revoke all on public.audit_log from public, anon, authenticated, service_role;
  -- The owner too: its own UPDATE/DELETE/TRUNCATE privileges go. It keeps INSERT for the definer
  -- functions (and, until hardened, its DDL rights: see the header).
  revoke update, delete, truncate on public.audit_log from postgres;
  grant select on public.audit_log to authenticated, service_role, torrelume_sentinel;

  revoke all on sequence public.audit_log_id_seq from public, anon, authenticated, service_role;

  revoke all on function public.audit_log_refuse_change() from public, anon, authenticated, service_role;
  revoke all on function public.audit_log_guard_insert()  from public, anon, authenticated, service_role;

  -- 4. RLS -------------------------------------------------------------------------------------------
  -- Admin reads through the same is_admin() gate as every table since 20260916000006; the sentinel
  -- reads everything. No INSERT/UPDATE/DELETE policy exists for anyone (postgres has BYPASSRLS).
  drop policy if exists admin_read on public.audit_log;
  create policy admin_read on public.audit_log
    for select to authenticated
    using (public.is_admin());

  drop policy if exists sentinel_read on public.audit_log;
  create policy sentinel_read on public.audit_log
    for select to torrelume_sentinel
    using (true);
end $audit$;
