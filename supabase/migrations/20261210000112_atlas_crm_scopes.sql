-- ADR-0027 D1, D5 and amendment A3 · docs/01-DATA-MODEL.md §9.18
--
-- Atlas and the contacts: two Agent API scopes and the Realtime feed of the conversations.
--
-- 1. Scopes. Atlas calls the Agent API with its **global** key (`atlas`), never a mandate (ADR-0026
--    A1). Contacts are other people's data, so reading them and logging a conversation are two scopes
--    of their own, text values in api_keys.scopes like the mail ones:
--      * `contacts:read`       — search people, read one person and where things stand with them;
--      * `interactions:write`  — log a call, meeting, message or visit (`source = 'atlas'`), and
--                                create its follow-up task.
--    A trigger allows them only on a global key (no mandate) whose agent is `atlas`, and
--    `interactions:write` only with `contacts:read` (logging needs the person found first). A second
--    trigger writes one audit row when a key's CRM scopes change. No `mandate_capability` value is
--    added: a mandate can never read contacts (A3: no MCP CRM tools).
--
-- 2. The grant. Atlas's live global key gets both scopes here, so nobody has to type an UPDATE by hand.
--    On a database without that key (a new install, a test database) it changes nothing. The app ignores
--    a scope it does not know, so an older app is not locked out by this.
--
-- 3. Realtime. `interactions` joins supabase_realtime: a conversation Atlas logs appears in the
--    project's "Conversations" without a reload. RLS applies to Realtime, so only the admin session
--    receives the rows.
--
-- Idempotent: `create or replace`, guarded triggers, a guarded publication change, an UPDATE that
-- skips keys already holding both scopes.

-- 1. only Atlas's global key may hold a CRM scope ------------------------------------------------------
create or replace function public.api_keys_crm_scopes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (new.scopes && array['contacts:read', 'interactions:write']) then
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
  return new;
end;
$$;

comment on function public.api_keys_crm_scopes_guard() is
  '(ADR-0027 D1, A3) — BEFORE INSERT/UPDATE on api_keys: contacts:read / interactions:write only on a global key (no mandate) whose agent is atlas; interactions:write only with contacts:read.';

drop trigger if exists api_keys_crm_scopes_guard on public.api_keys;
create trigger api_keys_crm_scopes_guard
  before insert or update of scopes, agent_id, mandate_id on public.api_keys
  for each row execute function public.api_keys_crm_scopes_guard();

-- Audit a change to a key's CRM scopes (the owner through RLS, or this migration / a superuser).
create or replace function public.api_keys_crm_scopes_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_crm text[] := array['contacts:read', 'interactions:write'];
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
  'AFTER INSERT/UPDATE OF scopes on api_keys: one audit row (api_key.crm_scopes) when the key''s contacts scopes change.';

drop trigger if exists api_keys_crm_scopes_audit on public.api_keys;
create trigger api_keys_crm_scopes_audit
  after insert or update of scopes on public.api_keys
  for each row execute function public.api_keys_crm_scopes_audit();

revoke all on function public.api_keys_crm_scopes_guard() from public, anon, authenticated, service_role;
revoke all on function public.api_keys_crm_scopes_audit() from public, anon, authenticated, service_role;

-- 2. Atlas's live global key gets both scopes ------------------------------------------------------------
-- The live global key tied to the atlas agent (agent_id). A revoked or mandate key is never touched; a
-- key that already holds both is left alone, so a re-run writes no audit row.
update public.api_keys k
   set scopes = array(select distinct s
                        from unnest(k.scopes || array['contacts:read', 'interactions:write']) s
                       order by s)
  from public.agents a
 where a.id = k.agent_id
   and a.slug = 'atlas'
   and k.mandate_id is null
   and k.revoked_at is null
   and not (k.scopes @> array['contacts:read', 'interactions:write']);

-- 3. Realtime ----------------------------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'interactions'
  ) then
    alter publication supabase_realtime add table public.interactions;
  end if;
end $$;
