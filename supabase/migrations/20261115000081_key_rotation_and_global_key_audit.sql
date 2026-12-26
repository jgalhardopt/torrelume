-- "New key" really rotates a mandate's key, and every new global key leaves an audit row.
-- ADR-0021 D1/D4 · docs/01-DATA-MODEL.md §9.14.7
--
-- Two gaps in how keys are made:
--
--   mandate_rotate_key(mandate, name?)   authenticated (is_admin)   "New key": revokes the
--                                        mandate's live keys, then mints one, in one transaction,
--                                        one audit row
--   api_keys_audit_global_create         AFTER INSERT trigger       every global key (mandate_id
--                                        null) created writes an audit row (actor owner for the admin
--                                        session, else system)
--
-- 1. "New key" (src/actions/mandates.ts mintKey) used to call mint_mandate_key alone, so the old
--    key kept working next to the new one: a rotation that rotated nothing. This revokes every live
--    key of the mandate and then calls public.mint_mandate_key (042/070, not redefined here: its
--    checks — admin, active and unexpired mandate, active agent, priced models — and its own
--    `mandate.key_mint` audit row stay the single source). If the mint raises, the whole call rolls
--    back, revocations included: never a mandate left without its old key and without a new one.
--    Result: mint_mandate_key's object plus `revoked` (count) and `revoked_key_ids`. The gateway key
--    (Bifrost) is not touched; the app's repair of a missing one (073) runs after, as before.
--
-- 2. Global keys bypass mandates (they authorise by scope on /api/webhooks/ingest and /api/agent/*,
--    docs/02 §1.2). Their creation was the one key change with no audit row. A trigger, not a call in
--    src/actions/settings.ts, so every writer is covered (the admin session through RLS, a SQL
--    session) and the row is in the same transaction as the key: it cannot be skipped or lost.
--    Mandate keys are audited by mint_mandate_key and do not fire it (WHEN mandate_id is null).
--
-- mandate_rotate_key is the owner's alone, like mint_mandate_key: the owner's cookie session, is_admin()
-- the real gate; it is on the function allowlist of supabase/hardening/harden-supabase-admin.sql for
-- authenticated; without that, its repair would revoke the grant made here. The trigger function has no
-- grants (a trigger needs none to fire). Re-runnable.

-- 1. mandate_rotate_key -----------------------------------------------------------------------------
create or replace function public.mandate_rotate_key(
  p_mandate_id uuid,
  p_name       text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_revoked uuid[];
  v_minted  jsonb;
begin
  if not public.is_admin() then
    raise exception 'mandate_rotate_key: an admin session is required' using errcode = '42501';
  end if;

  -- The mandate row first, so two "New key" clicks on the same mandate run one after the other
  -- (mint_mandate_key takes the same lock again, in this transaction).
  perform 1 from public.mandates where id = p_mandate_id for update;

  with revoked as (
    update public.api_keys
       set revoked_at = now()
     where mandate_id = p_mandate_id
       and revoked_at is null
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_revoked from revoked;

  -- Raises for an unknown, paused, revoked or expired mandate, an inactive agent or an unpriced
  -- model: the revocations above roll back with it.
  v_minted := public.mint_mandate_key(p_mandate_id, p_name);

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mandate.key_rotate', 'mandate:' || p_mandate_id, 'allowed',
          jsonb_build_object('mandate_id', p_mandate_id, 'agent_id', v_minted -> 'agent_id',
                             'revoked', cardinality(v_revoked),
                             'revoked_key_ids', to_jsonb(v_revoked[1:200]),
                             'key_id', v_minted -> 'id', 'key_prefix', v_minted -> 'prefix'));

  return v_minted || jsonb_build_object('revoked', cardinality(v_revoked),
                                        'revoked_key_ids', to_jsonb(v_revoked));
end;
$$;

comment on function public.mandate_rotate_key(uuid, text) is
  'Admin only (is_admin()): "New key". Revokes every live key of the mandate, then mints one through mint_mandate_key (same checks, its mandate.key_mint row), in one transaction (a refused mint rolls the revocations back), plus one mandate.key_rotate audit row. Returns mint_mandate_key''s {id, key, prefix, name, mandate_id, agent_id, expires_at} plus {revoked, revoked_key_ids}.';

-- 2. every global key created is audited ---------------------------------------------------------------
create or replace function public.api_keys_audit_global_create()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
          'api_key.global_create', 'api_key:' || new.id, 'allowed',
          jsonb_build_object('key_id', new.id, 'name', left(new.name, 200), 'key_prefix', new.key_prefix,
                             'scopes', to_jsonb(new.scopes), 'agent_id', new.agent_id,
                             'bypasses_mandates', true));
  return null;
end;
$$;

comment on function public.api_keys_audit_global_create() is
  'AFTER INSERT on api_keys WHEN mandate_id is null: one api_key.global_create audit row (actor owner for the admin session, else system; name, prefix, scopes, agent). Global keys bypass mandates; their creation is never silent.';

drop trigger if exists api_keys_audit_global_create on public.api_keys;
create trigger api_keys_audit_global_create
  after insert on public.api_keys
  for each row
  when (new.mandate_id is null)
  execute function public.api_keys_audit_global_create();

-- 3. grants ------------------------------------------------------------------------------------------------
revoke all on function public.mandate_rotate_key(uuid, text)     from public, anon, authenticated, service_role;
revoke all on function public.api_keys_audit_global_create()     from public, anon, authenticated, service_role;

grant execute on function public.mandate_rotate_key(uuid, text) to authenticated;
