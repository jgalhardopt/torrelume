-- ADR-0021 D1, D3, D7 · docs/01-DATA-MODEL.md §9.14.2
--
-- Agent workspace, part 3 of 6: mandates, the role templates they are made from, and the link from
-- a torrelume key to the mandate it was minted from.
--
-- A mandate is the owner's grant to one agent: which projects (an explicit list; empty = none; there is
-- no "all"), which capabilities (the D3 catalogue), which models, what budget, which meter, until
-- when. Every key an agent holds is minted from one (042 mint_mandate_key) and dies with it.
--
-- Rules the database enforces, so no writer (UI, server code, a future agent) can drift:
--   * every mandate expires: default now() + 30 days, 90 for role `checker` (ADR-0021 D1),
--     at most 366 days after creation;
--   * budgets are null (= no cap at that grain) or >= 0 and never NaN (NaN compares greater than
--     every number, so it would pass ">=" and break every comparison after), run <= day <= month;
--     tokens/min > 0;
--   * the subscription meter carries no € budget (D2b: no money cap applies there); an API mandate
--     lists its models explicitly (the gateway prices calls from its price sheet, so a model
--     outside it would cost €0: no wildcard, never an empty list) and has a day or month cap;
--   * `revoked` is final, `agent_id` never changes, a paused mandate says why;
--   * project ids must exist when written; model ids are plain identifiers;
--   * a key minted from a mandate carries no global scope (`scopes = '{}'`), so the existing
--     /api/webhooks/ingest and /api/agent/* routes answer it 403: mandate keys are for the MCP
--     server, which checks the mandate on every call. Existing global keys (mandate_id null) are
--     untouched.
--
-- Writes: the admin session through RLS (the owner creates, edits, pauses, re-activates); the sentinel
-- only through sentinel_pause_mandate / sentinel_revoke_mandate (042), which can never activate.
-- Every change writes an audit_log row (trigger below); revoking also revokes the mandate's keys.

-- 1. templates --------------------------------------------------------------------------------------
create table if not exists public.mandate_templates (
  role              public.mandate_role primary key,
  label             text not null check (char_length(label) between 1 and 80),
  description       text not null default '' check (char_length(description) <= 1000),
  capabilities      public.mandate_capability[] not null default '{}'
    check (array_position(capabilities, null) is null),
  allowed_models    text[] not null default '{}'
    check (array_position(allowed_models, null) is null and cardinality(allowed_models) <= 30),
  eur_per_run       numeric(12, 4) check (eur_per_run is null or (eur_per_run >= 0 and eur_per_run <> 'NaN'::numeric)),
  eur_per_day       numeric(12, 4) check (eur_per_day is null or (eur_per_day >= 0 and eur_per_day <> 'NaN'::numeric)),
  eur_per_month     numeric(12, 4) check (eur_per_month is null or (eur_per_month >= 0 and eur_per_month <> 'NaN'::numeric)),
  tokens_per_minute integer check (tokens_per_minute is null or tokens_per_minute > 0),
  meter             public.usage_meter not null default 'api',
  updated_at        timestamptz not null default now(),
  constraint mandate_templates_budget_order check (
    (eur_per_run is null or eur_per_day is null or eur_per_run <= eur_per_day)
    and (eur_per_day is null or eur_per_month is null or eur_per_day <= eur_per_month)
    and (eur_per_run is null or eur_per_month is null or eur_per_run <= eur_per_month)
  ),
  constraint mandate_templates_subscription_no_eur check (
    meter = 'api' or (eur_per_run is null and eur_per_day is null and eur_per_month is null)
  ),
  constraint mandate_templates_api_models_listed check (meter <> 'api' or cardinality(allowed_models) > 0)
);

comment on table public.mandate_templates is
  'One row per role: the default capabilities, models, budgets and meter a new mandate starts from. Never carries projects: a mandate always names its own. See ADR-0021 D1, D7.';

drop trigger if exists mandate_templates_set_updated_at on public.mandate_templates;
create trigger mandate_templates_set_updated_at
  before update on public.mandate_templates
  for each row execute function extensions.moddatetime(updated_at);

-- Defaults, editable by the owner on the Sentinel page. `on conflict do nothing` so a re-run never
-- overwrites their edits. Budgets are starting points in €; the owner sets the real numbers.
-- session.open is in no template yet.
insert into public.mandate_templates
  (role, label, description, capabilities, allowed_models,
   eur_per_run, eur_per_day, eur_per_month, tokens_per_minute, meter)
values
  ('builder', 'Builder',
   'Works on tasks in the projects it is given, through the gateway (opencode or Hermes on a non-subscription model).',
   '{project.read,task.read,task.write,note.write,report.write,approval.request}',
   '{deepseek-v4-pro,deepseek-flash}', 1.00, 5.00, 50.00, 200000, 'api'),
  ('reviewer', 'Reviewer',
   'Reviews the diff, the spec and the check results of work made by another model family (ADR-0021 D7); comments and writes the review report.',
   '{project.read,task.read,task.write,note.write,report.write}',
   '{deepseek-v4-pro,claude-sonnet-5-5}', 0.50, 3.00, 30.00, 150000, 'api'),
  ('checker', 'Checker (loop)',
   'Runs a recurring check and reports findings (report-only). Mandates from this role last 90 days.',
   '{project.read,task.read,check.report,report.write}',
   '{claude-haiku-5-5,deepseek-flash}', 0.20, 1.00, 15.00, 100000, 'api'),
  ('coordinator', 'Coordinator (Atlas)',
   'Atlas: triage and acting on the owner''s command only (ADR-0009); no shell.',
   '{project.read,task.read,task.write,note.write,phase.write,approval.request}',
   '{deepseek-flash,google/gemini-3.1-flash-lite}', 0.10, 1.00, 10.00, 50000, 'api'),
  ('mac_sessions', 'The owner''s own sessions',
   'Claude Code sessions the owner runs on their own computer, on a subscription: window limits, no € cap (ADR-0021 D2b).',
   '{project.read,task.read,task.write,note.write,report.write,phase.write,approval.request}',
   '{claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5}', null, null, null, null, 'subscription'),
  ('ci_claude', 'Claude Code CI (build and review)',
   'Claude Code in continuous integration (build and review runners), on the subscription; it yields to the owner at 70 % / 80 % of the windows.',
   '{project.read,task.read,task.write,note.write,report.write,check.report}',
   '{claude-opus-5-5,claude-sonnet-5-5}', null, null, null, null, 'subscription')
on conflict (role) do nothing;

-- 2. mandates ----------------------------------------------------------------------------------------
create table if not exists public.mandates (
  id                uuid primary key default gen_random_uuid(),
  -- Restrict: an agent with mandates (and therefore history) cannot be deleted from under them.
  agent_id          uuid not null references public.agents(id) on delete restrict,
  -- The template it came from; null = made by hand. Decides the default expiry.
  role              public.mandate_role,
  project_ids       uuid[] not null default '{}',
  capabilities      public.mandate_capability[] not null default '{}',
  allowed_models    text[] not null default '{}',
  eur_per_run       numeric(12, 4) check (eur_per_run is null or (eur_per_run >= 0 and eur_per_run <> 'NaN'::numeric)),
  eur_per_day       numeric(12, 4) check (eur_per_day is null or (eur_per_day >= 0 and eur_per_day <> 'NaN'::numeric)),
  eur_per_month     numeric(12, 4) check (eur_per_month is null or (eur_per_month >= 0 and eur_per_month <> 'NaN'::numeric)),
  tokens_per_minute integer check (tokens_per_minute is null or tokens_per_minute > 0),
  meter             public.usage_meter not null default 'api',
  -- '-infinity' is only a marker meaning "not given": mandates_before_write replaces it with the
  -- role's default before any check runs, so no stored row ever carries it.
  expires_at        timestamptz not null default '-infinity',
  status            public.mandate_status not null default 'active',
  -- Why it is not active: the last pause or revoke reason.
  paused_reason     text check (paused_reason is null or char_length(paused_reason) between 1 and 500),
  status_changed_at timestamptz,
  -- The LLM gateway's virtual-key id for this mandate (Bifrost): an id, never the key. The
  -- sentinel's drift rule matches gateway keys to live mandates through it.
  gateway_key_id    text unique
    check (gateway_key_id is null or (char_length(gateway_key_id) between 1 and 200 and gateway_key_id !~ '\s')),
  created_by        uuid default auth.uid() references auth.users(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint mandates_project_ids_valid check (
    array_position(project_ids, null) is null and cardinality(project_ids) <= 50
  ),
  constraint mandates_capabilities_valid check (array_position(capabilities, null) is null),
  constraint mandates_models_valid check (
    array_position(allowed_models, null) is null and cardinality(allowed_models) <= 30
  ),
  constraint mandates_budget_order check (
    (eur_per_run is null or eur_per_day is null or eur_per_run <= eur_per_day)
    and (eur_per_day is null or eur_per_month is null or eur_per_day <= eur_per_month)
    and (eur_per_run is null or eur_per_month is null or eur_per_run <= eur_per_month)
  ),
  constraint mandates_subscription_no_eur check (
    meter = 'api' or (eur_per_run is null and eur_per_day is null and eur_per_month is null)
  ),
  constraint mandates_api_models_listed check (meter <> 'api' or cardinality(allowed_models) > 0),
  constraint mandates_api_capped check (
    meter <> 'api' or eur_per_day is not null or eur_per_month is not null
  ),
  constraint mandates_expiry_window check (
    expires_at > created_at and expires_at <= created_at + interval '366 days'
  ),
  constraint mandates_paused_has_reason check (status <> 'paused' or paused_reason is not null)
);

comment on table public.mandates is
  'The owner''s grant to one agent: projects (explicit list, empty = none, never "all"), capabilities, models, budgets, meter, expiry, status. Every mandate key (api_keys.mandate_id) dies with it. See ADR-0021 D1.';
comment on column public.mandates.project_ids is
  'Explicit project scope. Empty = no project. There is no wildcard. Checked to exist on write.';
comment on column public.mandates.expires_at is
  'Default now() + 30 days, or + 90 days for role checker (set by mandates_before_write); at most 366 days after created_at.';
comment on column public.mandates.gateway_key_id is
  'The LLM gateway''s virtual-key id minted for this mandate (an id, not the secret). Unique; null until the gateway key exists.';
comment on column public.mandates.allowed_models is
  'Explicit model ids. Required (non-empty) on the api meter: the gateway prices calls from its price sheet and an unlisted model would cost €0.';
comment on column public.mandates.meter is
  'api = € through the gateway, capped by eur_* (ADR-0021 D2b); subscription = Claude plan windows, no € budget allowed.';

create index if not exists mandates_agent_idx on public.mandates (agent_id);
create index if not exists mandates_live_idx on public.mandates (expires_at) where status in ('active', 'paused');
create index if not exists mandates_projects_idx on public.mandates using gin (project_ids);

drop trigger if exists mandates_set_updated_at on public.mandates;
create trigger mandates_set_updated_at
  before update on public.mandates
  for each row execute function extensions.moddatetime(updated_at);

-- 2a. before: defaults, normalisation, invariants ----------------------------------------------------
-- security definer only so the project-existence check sees every project regardless of the
-- caller's RLS; it reads, it never writes anything but NEW.
create or replace function public.mandates_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_missing uuid;
  v_model   text;
begin
  if tg_op = 'INSERT' then
    -- The expiry window is measured from creation, so creation is the database's clock, not the
    -- writer's: a forward-dated created_at would stretch the 366-day cap.
    new.created_at := now();
    if new.status not in ('active', 'paused') then
      raise exception 'a new mandate starts active or paused, not %', new.status using errcode = '23514';
    end if;
    if new.expires_at = '-infinity'::timestamptz then
      new.expires_at := now() + case when new.role = 'checker' then interval '90 days'
                                     else interval '30 days' end;
    end if;
  else
    if new.agent_id is distinct from old.agent_id then
      raise exception 'mandates.agent_id cannot change; create a new mandate' using errcode = '23514';
    end if;
    if new.created_at is distinct from old.created_at then
      raise exception 'mandates.created_at cannot change' using errcode = '23514';
    end if;
    if old.status = 'revoked' and new.status <> 'revoked' then
      raise exception 'mandate % is revoked; a revoked mandate is final', old.id using errcode = '23514';
    end if;
    if new.status is distinct from old.status then
      new.status_changed_at := now();
    end if;
  end if;

  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
    new.paused_reason := null;
  end if;
  if new.status = 'active'
     and (tg_op = 'INSERT' or old.status <> 'active' or new.expires_at is distinct from old.expires_at)
     and new.expires_at <= now() then
    raise exception 'an active mandate must expire in the future' using errcode = '23514';
  end if;

  -- Sorted and de-duplicated, so "same grant" compares equal and the audit diff stays readable.
  new.project_ids := coalesce(
    (select array_agg(distinct p order by p) from unnest(new.project_ids) as p), '{}');
  new.capabilities := coalesce(
    (select array_agg(distinct c order by c) from unnest(new.capabilities) as c), '{}');
  new.allowed_models := coalesce(
    (select array_agg(distinct m order by m) from unnest(new.allowed_models) as m), '{}');

  select m into v_model
    from unnest(new.allowed_models) as m
   where m !~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$'
   limit 1;
  if found then
    raise exception 'invalid model id %', v_model using errcode = '23514';
  end if;

  if tg_op = 'INSERT' or new.project_ids is distinct from old.project_ids then
    select p into v_missing
      from unnest(new.project_ids) as p
     where not exists (select 1 from public.projects pr where pr.id = p)
     limit 1;
    if found then
      raise exception 'unknown project % in mandate', v_missing using errcode = '23503';
    end if;
  end if;

  return new;
end;
$$;

comment on function public.mandates_before_write() is
  'BEFORE INSERT/UPDATE on mandates: created_at = now(), role-based expiry default, sorted/deduplicated arrays, model id format, project existence, immutable agent_id/created_at, revoked is final.';

drop trigger if exists mandates_before_write on public.mandates;
create trigger mandates_before_write
  before insert or update on public.mandates
  for each row execute function public.mandates_before_write();

-- 2b. after: audit every change, revoke keys with the mandate ----------------------------------------
-- The actor: the sentinel/expiry RPCs set `torrelume.actor_kind` for their own transaction (042);
-- otherwise an admin session is the owner, anything else is `system`.
create or replace function public.mandates_after_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind   public.audit_actor_kind;
  v_action text;
  v_reason text;
  v_meta   jsonb;
begin
  v_kind := case
    when coalesce(current_setting('torrelume.actor_kind', true), '') in ('sentinel', 'gateway', 'system')
      then current_setting('torrelume.actor_kind', true)::public.audit_actor_kind
    when public.is_admin() then 'owner'::public.audit_actor_kind
    else 'system'::public.audit_actor_kind
  end;

  if tg_op = 'INSERT' then
    v_action := 'mandate.create';
    v_meta := jsonb_build_object(
      'role', new.role, 'status', new.status, 'project_ids', to_jsonb(new.project_ids),
      'capabilities', to_jsonb(new.capabilities), 'allowed_models', to_jsonb(new.allowed_models),
      'eur_per_run', new.eur_per_run, 'eur_per_day', new.eur_per_day,
      'eur_per_month', new.eur_per_month, 'tokens_per_minute', new.tokens_per_minute,
      'meter', new.meter, 'expires_at', new.expires_at);
  elsif new.status is distinct from old.status then
    v_action := 'mandate.' || new.status::text;
    v_reason := case when new.status in ('paused', 'revoked') then new.paused_reason end;
    v_meta := jsonb_build_object('from', old.status, 'to', new.status);
  else
    select jsonb_object_agg(o.key, jsonb_build_object('from', o.value, 'to', n.value))
      into v_meta
      from jsonb_each(to_jsonb(old)) as o
      join jsonb_each(to_jsonb(new)) as n using (key)
     where o.value is distinct from n.value
       and o.key not in ('updated_at', 'status_changed_at');
    if v_meta is null then
      return null;
    end if;
    v_action := 'mandate.update';
  end if;

  insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
  values (v_kind, v_action, 'mandate:' || new.id, 'allowed', v_reason,
          v_meta || jsonb_build_object('mandate_id', new.id, 'agent_id', new.agent_id));

  if tg_op = 'UPDATE' and new.status = 'revoked' and old.status <> 'revoked' then
    update public.api_keys
       set revoked_at = now()
     where mandate_id = new.id
       and revoked_at is null;
  end if;

  return null;
end;
$$;

comment on function public.mandates_after_write() is
  'AFTER INSERT/UPDATE on mandates: one audit_log row per change (actor owner/sentinel/system), and revoking a mandate revokes its api_keys.';

drop trigger if exists mandates_after_write on public.mandates;
create trigger mandates_after_write
  after insert or update on public.mandates
  for each row execute function public.mandates_after_write();

-- 3. api_keys.mandate_id -------------------------------------------------------------------------------
-- Nullable: every existing key is a global key and keeps working exactly as before. Restrict, not
-- set null: a deleted mandate must never turn its keys into global keys.
alter table public.api_keys
  add column if not exists mandate_id uuid references public.mandates(id) on delete restrict;

comment on column public.api_keys.mandate_id is
  'The mandate this key was minted from (042 mint_mandate_key). Null = a global key (scopes ingest / agent:read / agent:act, docs/02 §1.2). A mandate key has no scopes; the MCP server authorises it by its mandate.';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'api_keys_mandate_keys_unscoped') then
    alter table public.api_keys
      add constraint api_keys_mandate_keys_unscoped check (mandate_id is null or scopes = '{}');
  end if;
end $$;

create index if not exists api_keys_mandate_idx on public.api_keys (mandate_id) where mandate_id is not null;

-- Which mandate a key belongs to, and which key it is, never change after the insert: otherwise an
-- UPDATE could detach a mandate key (mandate_id = null) and give it global scopes, or swap a hash.
create or replace function public.api_keys_write_once()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.mandate_id is distinct from old.mandate_id then
    raise exception 'api_keys.mandate_id is write-once (key %)', old.id using errcode = '23514';
  end if;
  if new.key_hash is distinct from old.key_hash then
    raise exception 'api_keys.key_hash is write-once (key %)', old.id using errcode = '23514';
  end if;
  return new;
end;
$$;

comment on function public.api_keys_write_once() is
  'BEFORE UPDATE OF mandate_id, key_hash on api_keys: both are fixed at insert.';

drop trigger if exists api_keys_write_once on public.api_keys;
create trigger api_keys_write_once
  before update of mandate_id, key_hash on public.api_keys
  for each row execute function public.api_keys_write_once();

-- A mandate key is born only inside mint_mandate_key (042), which is audited: the function sets the
-- transaction-local flag torrelume.minting around its own insert. The admin session (PostgREST) cannot
-- set it, so it can still create and revoke global keys (src/actions/settings.ts) but not mandate
-- keys; a SQL session as postgres or a superuser could, as it can do anything else.
create or replace function public.api_keys_mandate_keys_minted()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.mandate_id is not null and coalesce(current_setting('torrelume.minting', true), '') <> 'on' then
    raise exception 'mandate keys are minted by public.mint_mandate_key() only' using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function public.api_keys_mandate_keys_minted() is
  'BEFORE INSERT on api_keys: a row with mandate_id comes only from mint_mandate_key (flag torrelume.minting).';

drop trigger if exists api_keys_mandate_keys_minted on public.api_keys;
create trigger api_keys_mandate_keys_minted
  before insert on public.api_keys
  for each row execute function public.api_keys_mandate_keys_minted();

-- service_role (server code) only stamps last_used_at (src/lib/{agent-api,ingest}/supabase-repository.ts);
-- keys are created and revoked by the admin session (src/actions/settings.ts, RLS) or minted by
-- mint_mandate_key. Without this, the service role could insert unaudited mandate keys.
revoke insert, update, delete, truncate on public.api_keys from service_role;
grant update (last_used_at) on public.api_keys to service_role;

-- 4. RLS and grants -----------------------------------------------------------------------------------
-- Same gate as every table since 20260916000006 (admin_all for authenticated, is_admin()), but the
-- privileges are narrowed instead of left at Supabase's default ALL: no DELETE on mandates for anyone
-- (a mandate ends as revoked/expired, its history stays), service_role reads only (agents write only
-- through RPCs), the sentinel reads mandates and nothing here is writable by it.
alter table public.mandates          enable row level security;
alter table public.mandate_templates enable row level security;

revoke all on public.mandates          from public, anon, authenticated, service_role;
revoke all on public.mandate_templates from public, anon, authenticated, service_role;

grant select, insert, update on public.mandates          to authenticated;
grant select, update         on public.mandate_templates to authenticated;
grant select on public.mandates          to service_role, torrelume_sentinel;
grant select on public.mandate_templates to service_role;

drop policy if exists admin_all on public.mandates;
create policy admin_all on public.mandates
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists sentinel_read on public.mandates;
create policy sentinel_read on public.mandates
  for select to torrelume_sentinel
  using (true);

drop policy if exists admin_all on public.mandate_templates;
create policy admin_all on public.mandate_templates
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on function public.api_keys_write_once()   from public, anon, authenticated, service_role;
revoke all on function public.api_keys_mandate_keys_minted() from public, anon, authenticated, service_role;
revoke all on function public.mandates_before_write() from public, anon, authenticated, service_role;
revoke all on function public.mandates_after_write()  from public, anon, authenticated, service_role;
