-- "Stop everything" also stops the global keys, reversibly.
-- ADR-0021 D4 · docs/01-DATA-MODEL.md §9.14.11
--
-- Until now kill_switch() (051) paused mandates only, and the global keys (api_keys.mandate_id is null:
-- the Hermes profiles, Atlas, ingest) kept working through /api/webhooks/ingest and /api/agent/* while
-- the dialog said that the keys stop working now. This migration makes that true:
--
--   api_keys.suspended_at                  reversible stop of one key (never set on a revoked one by
--                                          the switch; revoked_at stays final and separate)
--   kill_switch(reason)       (redefined)  also suspends every non-revoked, not-yet-suspended global
--                                          key in the same transaction; the event detail, the one
--                                          audit row and the result carry the count and the ids
--   global_keys_resume(note?) authenticated (is_admin)   clears suspended_at on the global keys,
--                                          audited (one row), returns the count
--   mandate_authorize         (redefined)  a suspended key is refused like a revoked one, reason
--                                          `key_suspended` (so agent_key_check / agent_grant_check
--                                          (044) and every MCP and Claude Code hooks RPC built on
--                                          them refuse it too; 044 delegates, no redefinition needed)
--
-- What the switch still does not stop, and the dialog says so: the calls an agent makes to a model
-- provider with a provider key of its own, as the Hermes profiles do. torrelume does not hold those keys;
-- only the limits set at each provider cap that spend. The app's /api/webhooks/ingest and /api/agent/*
-- refuse a suspended key in src/lib/auth/api-keys.ts (which reads suspended_at with revoked_at).
--
-- 039's guards on api_keys still hold: api_keys_write_once fires on mandate_id/key_hash only;
-- service_role keeps UPDATE (last_used_at) only, so server code can neither suspend nor resume; the
-- two definer functions here run as their owner. global_keys_resume is the owner's alone, like
-- mandate_resume (071): the owner's cookie session, is_admin() the real gate, actor `owner`; it is on
-- the function allowlist of supabase/hardening/harden-supabase-admin.sql for authenticated; without
-- that, its repair would revoke the grant made here. Re-runnable.

-- 1. the column -------------------------------------------------------------------------------------
alter table public.api_keys
  add column if not exists suspended_at timestamptz;

comment on column public.api_keys.suspended_at is
  'Set by kill_switch() on every live global key (mandate_id null), cleared by global_keys_resume(). A suspended key is refused exactly like a revoked one (API routes, mandate_authorize reason key_suspended); unlike revoked_at it is reversible.';

-- 2. mandate_authorize: a suspended key is refused ----------------------------------------------------
-- Same signature, grants (none: internal) and order of checks as 042, plus one check right after the
-- revoked one: a revoked key stays `key_revoked` (final wins), a suspended live one is
-- `key_suspended`, before `no_mandate`, so a suspended global key shows why it is stopped.
create or replace function public.mandate_authorize(
  p_key_hash   text,
  p_capability public.mandate_capability,
  p_project_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k public.api_keys%rowtype;
  m public.mandates%rowtype;
  a public.agents%rowtype;
  v_out jsonb;
begin
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;

  select * into k from public.api_keys where key_hash = p_key_hash;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;
  v_out := jsonb_build_object('key_id', k.id, 'key_prefix', k.key_prefix, 'mandate_id', k.mandate_id);

  if k.revoked_at is not null then
    return v_out || jsonb_build_object('ok', false, 'reason', 'key_revoked');
  end if;
  if k.suspended_at is not null then
    return v_out || jsonb_build_object('ok', false, 'reason', 'key_suspended');
  end if;
  if k.mandate_id is null then
    return v_out || jsonb_build_object('ok', false, 'reason', 'no_mandate');
  end if;

  select * into m from public.mandates where id = k.mandate_id;
  v_out := v_out || jsonb_build_object('agent_id', m.agent_id);
  if m.status <> 'active' then
    return v_out || jsonb_build_object('ok', false, 'reason', 'mandate_' || m.status::text);
  end if;
  if m.expires_at <= now() then
    return v_out || jsonb_build_object('ok', false, 'reason', 'mandate_expired');
  end if;

  select * into a from public.agents where id = m.agent_id;
  v_out := v_out || jsonb_build_object('agent_slug', a.slug);
  if not a.active then
    return v_out || jsonb_build_object('ok', false, 'reason', 'agent_inactive');
  end if;

  if p_capability is null or not (p_capability = any (m.capabilities)) then
    return v_out || jsonb_build_object('ok', false, 'reason', 'capability_missing');
  end if;
  if p_project_id is null or not (p_project_id = any (m.project_ids))
     or not exists (select 1 from public.projects p where p.id = p_project_id) then
    return v_out || jsonb_build_object('ok', false, 'reason', 'project_not_in_mandate');
  end if;

  return v_out || jsonb_build_object('ok', true);
end;
$$;

comment on function public.mandate_authorize(text, public.mandate_capability, uuid) is
  'Internal: {ok, reason?, key_id, key_prefix, mandate_id, agent_id, agent_slug} for a key hash, a capability and a project. Reasons: unknown_key, key_revoked, key_suspended, no_mandate, mandate_paused/revoked/expired, agent_inactive, capability_missing, project_not_in_mandate. No grants: called by other definer functions only.';

-- 3. kill_switch: mandates and global keys ------------------------------------------------------------
-- Same signature, grants, admin gate and result keys as 051, plus `suspended_keys` (count) and
-- `key_ids`. Every active mandate → paused (reason kill_switch, each audited by the mandates
-- trigger as the owner); every live global key → suspended_at = now(); one critical sentinel event and
-- one audit row, both naming the counts and the ids (the first 200 of each). Never activates.
create or replace function public.kill_switch(p_reason text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), 'sem motivo'), 300);
  v_ids    uuid[];
  v_keys   uuid[];
  v_event  bigint;
begin
  if not public.is_admin() then
    raise exception 'kill_switch: an admin session is required' using errcode = '42501';
  end if;

  with paused as (
    update public.mandates
       set status = 'paused', paused_reason = 'kill_switch'
     where status = 'active'
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_ids from paused;

  -- The global keys: Hermes profiles, Atlas, ingest. A mandate key is stopped by its mandate's pause.
  with suspended as (
    update public.api_keys
       set suspended_at = now()
     where mandate_id is null
       and revoked_at is null
       and suspended_at is null
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_keys from suspended;

  insert into public.sentinel_events (rule, severity, detail, action_taken)
  values ('kill_switch', 'critical',
          jsonb_build_object(
            'summary', format('Kill switch: %s mandato(s) pausado(s), %s chave(s) global(is) suspensa(s). Motivo: %s',
                              cardinality(v_ids), cardinality(v_keys), v_reason),
            'reason', v_reason,
            'paused', cardinality(v_ids),
            'mandate_ids', to_jsonb(v_ids[1:200]),
            'suspended_keys', cardinality(v_keys),
            'key_ids', to_jsonb(v_keys[1:200])),
          'kill_switch')
  returning id into v_event;

  insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
  values ('owner', 'kill_switch', 'sentinel_event:' || v_event, 'allowed', v_reason,
          jsonb_build_object('paused', cardinality(v_ids), 'event_id', v_event,
                             'suspended_keys', cardinality(v_keys), 'key_ids', to_jsonb(v_keys[1:200])));

  return jsonb_build_object('paused', cardinality(v_ids), 'mandate_ids', to_jsonb(v_ids),
                            'event_id', v_event,
                            'suspended_keys', cardinality(v_keys), 'key_ids', to_jsonb(v_keys));
end;
$$;

comment on function public.kill_switch(text) is
  'Admin only (is_admin(), ADR-0021 D4): pauses every active mandate (paused_reason kill_switch) and suspends every live global key (api_keys.suspended_at, mandate_id null), writes one critical sentinel event (action kill_switch) and one audit row with both counts and ids; returns {paused, mandate_ids, event_id, suspended_keys, key_ids}. Never activates anything.';

-- 4. global_keys_resume -------------------------------------------------------------------------------
-- The owner's way back for the global keys, after a kill switch: clears suspended_at on every live
-- (not revoked) global key. One `global_keys.resume` audit row per call, also when nothing was
-- suspended. A note over 500 characters is refused, returned with a `refused` audit row (an exception
-- would roll the row back), like mandate_resume. A non-admin caller is raised (42501).
create or replace function public.global_keys_resume(p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_keys uuid[];
begin
  if not public.is_admin() then
    raise exception 'global_keys_resume: an admin session is required' using errcode = '42501';
  end if;

  if v_note is not null and char_length(v_note) > 500 then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'global_keys.resume', 'api_keys:global', 'refused', 'invalid_note',
            jsonb_build_object('note', left(v_note, 500)));
    return jsonb_build_object('ok', false, 'reason', 'invalid_note');
  end if;

  with resumed as (
    update public.api_keys
       set suspended_at = null
     where mandate_id is null
       and revoked_at is null
       and suspended_at is not null
    returning id
  )
  select coalesce(array_agg(id order by id), '{}') into v_keys from resumed;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'global_keys.resume', 'api_keys:global', 'allowed',
          jsonb_build_object('resumed', cardinality(v_keys), 'key_ids', to_jsonb(v_keys[1:200]),
                             'note', v_note));

  return jsonb_build_object('ok', true, 'resumed', cardinality(v_keys), 'key_ids', to_jsonb(v_keys));
end;
$$;

comment on function public.global_keys_resume(text) is
  'Admin only (is_admin()): clears api_keys.suspended_at on every live global key (mandate_id null, not revoked) after a kill switch, with one global_keys.resume audit row (count, ids, the owner''s note). Returns {ok, resumed, key_ids}; a note over 500 characters → {ok:false, reason:invalid_note}, audited. The sentinel, the gateway and server code cannot call it.';

-- 5. grants -----------------------------------------------------------------------------------------------
-- kill_switch and mandate_authorize keep theirs (`create or replace`); re-asserted for kill_switch.
revoke all on function public.mandate_authorize(text, public.mandate_capability, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.kill_switch(text)        from public, anon, authenticated, service_role;
revoke all on function public.global_keys_resume(text) from public, anon, authenticated, service_role;

grant execute on function public.kill_switch(text)        to authenticated;
grant execute on function public.global_keys_resume(text) to authenticated;
