-- ADR-0027 D1, D2 and amendment A5 · docs/01-DATA-MODEL.md §9.18
--
-- Atlas may create and edit people.
--
-- 1. Scope. A third contacts scope, `contacts:write`, a text value in api_keys.scopes like the two of
--    112. The 112 guard is widened: it too only on a global key (no mandate) whose agent is `atlas`,
--    and only with `contacts:read` (Atlas finds the person before it writes). The 112 audit trigger
--    now also writes its `api_key.crm_scopes` row when `contacts:write` comes or goes.
--    No grant here (unlike 112): the scope is added to Atlas's live key by hand, once an app that
--    knows it is running, so the owner decides when Atlas starts writing people.
--
-- 2. Author. `contacts.created_by` and `organizations.created_by`: 'owner' (the UI, the import, every
--    row that exists today) or the agent's slug, 'atlas' when the Agent API made the row. Display and
--    audit only, never access control; the same shape and check as `interactions.created_by` (103).
--    `/contactos` shows "by Atlas" from it.
--
-- Additive: two columns with a default (existing rows read 'owner'), two functions replaced with the
-- same signatures, owners and privileges. No new function, nothing for the allowlist in
-- supabase/hardening, no RLS change: browsers keep the admin-only `admin_all` of 103.
--
-- Idempotent: `add column if not exists`, `create or replace`, guarded constraint and triggers.

-- 1. author columns -------------------------------------------------------------------------------------
alter table public.contacts
  add column if not exists created_by text not null default 'owner';
alter table public.organizations
  add column if not exists created_by text not null default 'owner';

do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.contacts'::regclass and conname = 'contacts_created_by_check') then
    alter table public.contacts
      add constraint contacts_created_by_check check (created_by ~ '^[a-z0-9][a-z0-9_:-]{0,63}$');
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.organizations'::regclass and conname = 'organizations_created_by_check') then
    alter table public.organizations
      add constraint organizations_created_by_check check (created_by ~ '^[a-z0-9][a-z0-9_:-]{0,63}$');
  end if;
end $$;

comment on column public.contacts.created_by is
  '(ADR-0027 A5) — ''owner'' (the UI, the import) or the agent''s slug (''atlas'': POST /api/agent/contacts). Display and audit only, never access control.';
comment on column public.organizations.created_by is
  '(ADR-0027 A5) — ''owner'' or ''atlas'' (an organisation Atlas created by name for a new person). Display and audit only.';

-- 2. the scope guard: contacts:write joins the 112 rules ------------------------------------------------
create or replace function public.api_keys_crm_scopes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (new.scopes && array['contacts:read', 'interactions:write', 'contacts:write']) then
    return new;
  end if;
  if new.mandate_id is not null then
    raise exception 'api_keys: a mandate key cannot hold a contacts scope (ADR-0027 A3)' using errcode = '42501';
  end if;
  if new.agent_id is null or not exists (select 1 from public.agents a
                                          where a.id = new.agent_id and a.slug = 'atlas') then
    raise exception 'api_keys: only Atlas''s key may hold a contacts scope (ADR-0027 D1)' using errcode = '42501';
  end if;
  if 'interactions:write' = any (new.scopes) and not ('contacts:read' = any (new.scopes)) then
    raise exception 'api_keys: interactions:write needs contacts:read' using errcode = '23514';
  end if;
  if 'contacts:write' = any (new.scopes) and not ('contacts:read' = any (new.scopes)) then
    raise exception 'api_keys: contacts:write needs contacts:read (ADR-0027 A5)' using errcode = '23514';
  end if;
  return new;
end;
$$;

comment on function public.api_keys_crm_scopes_guard() is
  '(ADR-0027 D1, A3, A5) — BEFORE INSERT/UPDATE on api_keys: contacts:read / interactions:write / contacts:write only on a global key (no mandate) whose agent is atlas; the two write scopes only with contacts:read.';

create or replace function public.api_keys_crm_scopes_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_crm text[] := array['contacts:read', 'interactions:write', 'contacts:write'];
  v_old text[] := case when tg_op = 'UPDATE'
                       then array(select s from unnest(old.scopes) s where s = any (v_crm) order by s)
                       else '{}'::text[] end;
  v_new text[] := array(select s from unnest(new.scopes) s where s = any (v_crm) order by s);
begin
  if v_old is distinct from v_new then
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
            'api_key.crm_scopes', 'api_key:' || new.id, 'allowed',
            jsonb_build_object('key_prefix', new.key_prefix, 'from', to_jsonb(v_old), 'to', to_jsonb(v_new)));
  end if;
  return null;
end;
$$;

comment on function public.api_keys_crm_scopes_audit() is
  '(ADR-0027 A5) — AFTER INSERT/UPDATE OF scopes on api_keys: one audit row (api_key.crm_scopes) when the key''s contacts scopes (read, interactions:write, contacts:write) change.';

-- The triggers of 112 already call these functions; they are created again here so that this file alone
-- leaves the guard and the audit in place.
drop trigger if exists api_keys_crm_scopes_guard on public.api_keys;
create trigger api_keys_crm_scopes_guard
  before insert or update of scopes, agent_id, mandate_id on public.api_keys
  for each row execute function public.api_keys_crm_scopes_guard();

drop trigger if exists api_keys_crm_scopes_audit on public.api_keys;
create trigger api_keys_crm_scopes_audit
  after insert or update of scopes on public.api_keys
  for each row execute function public.api_keys_crm_scopes_audit();

revoke all on function public.api_keys_crm_scopes_guard() from public, anon, authenticated, service_role;
revoke all on function public.api_keys_crm_scopes_audit() from public, anon, authenticated, service_role;
