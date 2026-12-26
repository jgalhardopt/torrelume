-- The models the LLM gateway prices, so a mandate on the API meter can only ever name a model that
-- costs something in the ledger.
-- ADR-0021 D1/D2 · docs/01-DATA-MODEL.md §9.14.13
--
-- Why: the gateway (Bifrost) computes € per call from its own price sheet. A model missing from the
-- sheet is billed €0, so its budget never trips. 039 already refuses an API mandate without an
-- explicit model list; this closes the other half: every model on an API mandate must be one the
-- gateway prices, checked where the key is born (`mint_mandate_key`), so a key for an unpriced model
-- never exists.
--
--   gateway_priced_models   one row per priced model id, as the gateway names it
--                           (`deepseek/deepseek-v4-flash`, `claude-haiku-5-5`), with € per million
--                           input / output tokens. No API role can write it: load it yourself from
--                           the gateway's price sheet over a direct database connection, and again after
--                           every price change. Read by the admin (the Sentinel page offers only these
--                           models) and by server code.
--   mint_mandate_key        redefined: same signature, grants, audit row and result as 042, plus the
--                           priced-model check for `meter = 'api'`. The subscription meter carries
--                           no € (D2b) and is not checked.
--
-- An empty table (no price sheet loaded yet) means no API mandate can get a key: it fails closed.
-- Re-runnable.

-- 1. the table -----------------------------------------------------------------------------------------
create table if not exists public.gateway_priced_models (
  -- The id exactly as a mandate lists it and the gateway serves it: same rule as mandates.allowed_models.
  model            text primary key
    check (model ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$'),
  provider         text not null
    check (provider ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  -- € per million tokens (a price sheet in € per token has to be multiplied by 10^6). Never NaN:
  -- NaN compares greater than every number and would poison any comparison after.
  eur_in_per_mtok  numeric(14, 6) not null
    check (eur_in_per_mtok >= 0 and eur_in_per_mtok <> 'NaN'::numeric),
  eur_out_per_mtok numeric(14, 6) not null
    check (eur_out_per_mtok >= 0 and eur_out_per_mtok <> 'NaN'::numeric),
  updated_at       timestamptz not null default now()
);

comment on table public.gateway_priced_models is
  'The models the LLM gateway prices (ADR-0021 D2), € per million input/output tokens. Loaded from the gateway''s price sheet, never written through the API; mint_mandate_key refuses an api mandate naming a model not listed here.';
comment on column public.gateway_priced_models.model is
  'The gateway model id, exactly as mandates.allowed_models names it (deepseek/deepseek-v4-flash, claude-haiku-5-5).';

alter table public.gateway_priced_models enable row level security;

-- Read by the admin session (RLS, is_admin) and server code; written by nobody through the API.
revoke all on public.gateway_priced_models from public, anon, authenticated, service_role;
grant select on public.gateway_priced_models to authenticated, service_role;

drop policy if exists admin_read on public.gateway_priced_models;
create policy admin_read on public.gateway_priced_models
  for select to authenticated
  using (public.is_admin());

-- 2. mint_mandate_key, with the priced-model check ------------------------------------------------------
-- Body identical to 042 except the block marked `070:`. Refusals raise (as every other refusal of this
-- function does: it is the owner's own admin call and the UI shows the message); the successful mint
-- writes the same `mandate.key_mint` audit row as before.
create or replace function public.mint_mandate_key(
  p_mandate_id uuid,
  p_name       text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m          public.mandates%rowtype;
  v_slug     text;
  v_name     text;
  v_key      text;
  v_id       uuid;
  v_unpriced text[];
begin
  if not public.is_admin() then
    raise exception 'mint_mandate_key: an admin session is required' using errcode = '42501';
  end if;

  select * into m from public.mandates where id = p_mandate_id for update;
  if not found then
    raise exception 'mint_mandate_key: unknown mandate %', p_mandate_id using errcode = 'P0002';
  end if;
  if m.status <> 'active' or m.expires_at <= now() then
    raise exception 'mint_mandate_key: mandate % is % (keys come only from an active, unexpired mandate)',
      m.id, case when m.status = 'active' then 'past its expiry' else m.status::text end
      using errcode = '22023';
  end if;

  -- 070: on the API meter every model must be one the gateway prices (an unpriced model would
  -- cost €0 and never trip a budget). An empty list cannot happen here (039 refuses it), and an
  -- empty price table refuses every API mandate.
  if m.meter = 'api' then
    select coalesce(array_agg(x.model order by x.model), '{}') into v_unpriced
      from unnest(m.allowed_models) as x(model)
     where not exists (select 1 from public.gateway_priced_models g where g.model = x.model);
    if cardinality(v_unpriced) > 0 or cardinality(m.allowed_models) = 0 then
      raise exception 'mint_mandate_key: model(s) not priced by the gateway: % (an api mandate may only name models in gateway_priced_models)',
        array_to_string(v_unpriced, ', ')
        using errcode = '22023', hint = 'unpriced_models';
    end if;
  end if;

  select a.slug into v_slug from public.agents a where a.id = m.agent_id and a.active;
  if not found then
    raise exception 'mint_mandate_key: the mandate''s agent is inactive' using errcode = '22023';
  end if;

  v_name := coalesce(nullif(btrim(p_name), ''), 'mandate:' || v_slug || coalesce(':' || m.role::text, ''));
  if char_length(v_name) > 100 then
    raise exception 'mint_mandate_key: name longer than 100 characters' using errcode = '22023';
  end if;

  v_key := 'gsk_' || translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_');

  perform set_config('torrelume.minting', 'on', true);       -- api_keys_mandate_keys_minted (039)
  insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id, mandate_id)
  values (v_name, encode(extensions.digest(v_key, 'sha256'), 'hex'), left(v_key, 8), '{}',
          m.agent_id, m.id)
  returning id into v_id;
  perform set_config('torrelume.minting', '', true);

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mandate.key_mint', 'api_key:' || v_id, 'allowed',
          jsonb_build_object('mandate_id', m.id, 'agent_id', m.agent_id, 'key_prefix', left(v_key, 8),
                             'name', v_name));

  -- The only time the plaintext exists outside the caller: it is not stored and not logged.
  return jsonb_build_object('id', v_id, 'key', v_key, 'prefix', left(v_key, 8), 'name', v_name,
                            'mandate_id', m.id, 'agent_id', m.agent_id, 'expires_at', m.expires_at);
end;
$$;

comment on function public.mint_mandate_key(uuid, text) is
  'Admin only (is_admin()): mints a gsk_ key for an active, unexpired mandate (scopes {}, agent and mandate set); on the api meter every allowed model must be in gateway_priced_models (else 22023, hint unpriced_models); audits it and returns {id, key, prefix, name, mandate_id, agent_id, expires_at}. The plaintext is returned once and never stored.';

-- `create or replace` keeps 042's grants; restated so this file alone says who may call it.
revoke all on function public.mint_mandate_key(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.mint_mandate_key(uuid, text) to authenticated;
