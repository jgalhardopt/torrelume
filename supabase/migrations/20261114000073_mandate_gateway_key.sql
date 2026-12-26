-- Gateway key on mint: creating an `api` mandate in the app also creates its virtual key at the LLM
-- gateway (Bifrost), through the app's admin client, and then binds the key's id here.
-- ADR-0021 D1/D4 · docs/01-DATA-MODEL.md §9.14.13
--
--   mandate_bind_gateway_key(mandate, gateway key id)   authenticated (is_admin)   null → id, audited
--
-- The flow (src/actions/mandates.ts): insert the mandate → POST the virtual key → this RPC → mint the
-- torrelume key. If the gateway refuses, the app revokes the mandate; if this RPC refuses or fails, the
-- app deletes the virtual key and revokes the mandate: no mandate without its key, no key without
-- its mandate. "New key", resume and extend repair an active api mandate that has no gateway key yet.
--
-- **Binding is the owner's alone**, like mandate_resume (071): it runs on the owner's cookie session, so
-- `is_admin()` is the real gate and the audit actor is `owner`; neither the sentinel, the gateway
-- role nor server code (service_role) may call it. It binds once: an id is never replaced or cleared
-- here (a different id = `already_bound`), and an id another mandate holds is refused before the
-- unique constraint would raise. The id is an id, never the key: the key's value (sk-bf-…) is never
-- sent to the database, and the audit row carries the id only.
--
-- Refusals of a state check are *returned* as {"ok": false, "reason": …} with a `refused` audit row
-- (an exception would roll the audit row back): not_found, not_api_meter, mandate_revoked,
-- invalid_gateway_key_id, already_bound, gateway_key_in_use. A non-admin caller is raised (42501).
-- The mandates trigger (039) also writes its own `mandate.update` row for the column change.
--
-- On the function allowlist of supabase/hardening/harden-supabase-admin.sql for authenticated; without
-- that, its repair would revoke the grant made here. Re-runnable (`create or replace`).

-- 1. mandate_bind_gateway_key ------------------------------------------------------------------------
create or replace function public.mandate_bind_gateway_key(
  p_mandate_id     uuid,
  p_gateway_key_id text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m        public.mandates%rowtype;
  v_reason text;
  v_holder uuid;
begin
  if not public.is_admin() then
    raise exception 'mandate_bind_gateway_key: an admin session is required' using errcode = '42501';
  end if;

  -- The column's own check (039): 1–200 characters, no whitespace. And never a key value: Bifrost's
  -- values start `sk-bf-`; one sent here by mistake is refused and not written anywhere.
  if p_gateway_key_id is null
     or char_length(p_gateway_key_id) not between 1 and 200
     or p_gateway_key_id ~ '\s'
     or p_gateway_key_id ~* '^sk-bf-' then
    v_reason := 'invalid_gateway_key_id';
  else
    select * into m from public.mandates where id = p_mandate_id for update;
    if not found then
      v_reason := 'not_found';
    elsif m.meter <> 'api' then
      v_reason := 'not_api_meter';
    elsif m.status = 'revoked' then
      v_reason := 'mandate_revoked';
    elsif m.gateway_key_id = p_gateway_key_id then
      return jsonb_build_object('ok', true, 'changed', false, 'mandate_id', m.id,
                                'gateway_key_id', m.gateway_key_id);
    elsif m.gateway_key_id is not null then
      v_reason := 'already_bound';
    else
      select x.id into v_holder from public.mandates x
       where x.gateway_key_id = p_gateway_key_id and x.id <> m.id;
      if found then
        v_reason := 'gateway_key_in_use';
      end if;
    end if;
  end if;

  if v_reason is not null then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'mandate.gateway_key_bound', 'mandate:' || coalesce(p_mandate_id::text, 'null'),
            'refused', v_reason,
            jsonb_build_object('mandate_id', p_mandate_id)
              -- An invalid "id" may be anything (a key value pasted by mistake): it is not kept.
              || case when v_reason = 'invalid_gateway_key_id' then '{}'::jsonb
                      else jsonb_build_object('gateway_key_id', p_gateway_key_id) end);
    return jsonb_build_object('ok', false, 'reason', v_reason, 'mandate_id', p_mandate_id);
  end if;

  update public.mandates set gateway_key_id = p_gateway_key_id where id = m.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mandate.gateway_key_bound', 'mandate:' || m.id, 'allowed',
          jsonb_build_object('mandate_id', m.id, 'agent_id', m.agent_id,
                             'gateway_key_id', p_gateway_key_id, 'status', m.status));

  return jsonb_build_object('ok', true, 'changed', true, 'mandate_id', m.id,
                            'gateway_key_id', p_gateway_key_id);
end;
$$;

comment on function public.mandate_bind_gateway_key(uuid, text) is
  'Admin only (is_admin(), ADR-0021 D1/D4): sets mandates.gateway_key_id once, on a live (not revoked) api mandate, to the LLM gateway''s virtual-key id the app just created, with a mandate.gateway_key_bound audit row (the id, never a key value). Same id again → {ok, changed:false}; refusals returned and audited: not_found, not_api_meter, mandate_revoked, invalid_gateway_key_id, already_bound, gateway_key_in_use. The sentinel, the gateway and service_role cannot call it.';

-- 2. grants --------------------------------------------------------------------------------------------
revoke all on function public.mandate_bind_gateway_key(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.mandate_bind_gateway_key(uuid, text) to authenticated;
