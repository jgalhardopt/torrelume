-- docs/adr/0021-agent-workspace-and-sentinel.md (D1–D4, D6, D7) · docs/01-DATA-MODEL.md §9.14
--
-- Agent workspace, part 1 of 6: the enums and the two service roles.
--
--   037 types + roles        038 audit_log (append-only)     039 mandates, templates, api_keys.mandate_id
--   040 usage_ledger, sentinel_events                         041 reports, project phase + history
--   042 RPCs and their grants
--
-- The rule: agents get access only to what the owner intends, and nothing runs, costs or is used
-- without a mandate. These migrations are the data half of that: who may do what (mandates), what it
-- cost (usage_ledger), what was done or refused (audit_log) and what the sentinel saw
-- (sentinel_events), plus two things the owner sees per project (phase, reports).
--
-- Migrations are append-only, so 000001–000036 are untouched. Every statement in 037–042 is
-- idempotent (guarded create type / role / constraint, `if not exists`, `create or replace`,
-- drop-then-create for triggers and policies, `on conflict do nothing` for seed rows), so the files
-- can be applied again.

-- 1. enums ------------------------------------------------------------------------------------------
-- Same guarded shape as 20260916000002_enums.sql: `create type` has no IF NOT EXISTS. Closed enums
-- rather than text + check: src/lib/contracts builds its Zod enums from the generated `Constants`, so
-- a value added here breaks the build until the contract follows (docs/02 header).
do $$
begin
  -- ADR-0021 D3: the whole catalogue. Never granted to agents, so never a value here: deciding
  -- approvals, creating or changing mandates or keys, reading other projects.
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'mandate_capability') then
    create type public.mandate_capability as enum (
      'project.read', 'task.read', 'task.write', 'note.write', 'report.write', 'phase.write',
      'approval.request', 'check.report', 'session.open'
    );
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'mandate_status') then
    create type public.mandate_status as enum ('active', 'paused', 'revoked', 'expired');
  end if;

  -- ADR-0021 D1/D7 role templates. `checker` is the loop role (90-day mandates); the rest get 30.
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'mandate_role') then
    create type public.mandate_role as enum (
      'builder', 'reviewer', 'checker', 'coordinator', 'mac_sessions', 'ci_claude'
    );
  end if;

  -- ADR-0021 D2b: money is only spent on `api`; `subscription` is governed by its window limits.
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'usage_meter') then
    create type public.usage_meter as enum ('api', 'subscription');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'usage_outcome') then
    -- The gateway's refusals (Bifrost): 402 over budget, 429 over tokens/minute, 401/403
    -- out of mandate.
    create type public.usage_outcome as enum (
      'ok', 'refused_budget', 'refused_rate', 'refused_mandate', 'error'
    );
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'usage_source') then
    create type public.usage_source as enum ('gateway', 'claude_statusline', 'otel', 'provider_report');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'audit_actor_kind') then
    create type public.audit_actor_kind as enum ('owner', 'agent', 'sentinel', 'gateway', 'system');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'audit_outcome') then
    create type public.audit_outcome as enum ('allowed', 'refused');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'sentinel_severity') then
    create type public.sentinel_severity as enum ('digest', 'alert', 'critical');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'sentinel_action') then
    create type public.sentinel_action as enum ('none', 'paused_mandate', 'paused_all', 'kill_switch');
  end if;

  -- ADR-0021 D6. Independent of projects.status (active/paused/archived): status says whether the
  -- project is live on the canvas, phase says where the work is.
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'project_phase') then
    create type public.project_phase as enum (
      'idea', 'discovery', 'build', 'review', 'launch', 'maintain', 'paused'
    );
  end if;
end $$;

-- 2. service roles ----------------------------------------------------------------------------------
-- ADR-0021 D4: the sentinel is a separate service with its own database role that can pause and
-- revoke but never grant. `torrelume_gateway` is the LLM gateway's writer: it appends usage
-- rows and reads spend, nothing else. Both are NOLOGIN here: the login and its password are set later
-- by the operator from a secret (`alter role … login password …`), never in a migration, so a
-- database restored from these files has no usable credential for either.
--
-- Neither role is granted to `authenticator`, so no JWT can make PostgREST assume it. Neither owns
-- anything. What each may do is granted table by table in 038–042 and nowhere else.
do $$
declare
  r text;
begin
  foreach r in array array['torrelume_sentinel', 'torrelume_gateway'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format(
        'create role %I nologin noinherit nocreatedb nocreaterole noreplication nobypassrls', r
      );
    end if;

    -- A role of the same name made by hand must not smuggle in more than this file would create.
    if exists (
      select 1 from pg_roles
       where rolname = r
         and (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)
    ) then
      raise exception 'role % exists with elevated attributes; fix it by hand before applying this migration', r;
    end if;
  end loop;
end $$;

comment on role torrelume_sentinel is
  'The sentinel service. Reads mandates/usage_ledger/audit_log/sentinel_events, inserts sentinel_events, calls sentinel_pause_mandate/sentinel_revoke_mandate/record_usage/mandate_spend. Never grants. NOLOGIN until the operator sets a password. See ADR-0021 D4.';
comment on role torrelume_gateway is
  'The LLM gateway writer. Calls record_usage and mandate_spend only. NOLOGIN until the operator sets a password. See ADR-0021 D2.';

-- Needed to resolve anything in `public` at all (the functions they may call live there).
grant usage on schema public to torrelume_sentinel, torrelume_gateway;
