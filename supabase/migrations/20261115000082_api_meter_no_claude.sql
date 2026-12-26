-- Claude models never run on the API meter: no key is minted for an api mandate that names one.
-- ADR-0021 D2, D2b · docs/01-DATA-MODEL.md §9.14.13
--
-- Claude belongs to the subscription meter (D2b: window limits, no €; the mac_sessions and ci_claude
-- templates). A key that bills Claude per token through the gateway would be a second, metered path to
-- the same models, outside the window rule. So the key for such a mandate is never born:
--
--   mint_mandate_key   redefined: same signature, grants, audit row and result as 070 (body copied),
--                      plus one block: on `meter = 'api'` it refuses any model whose priced provider
--                      is `anthropic` (gateway_priced_models) or whose id is a Claude id (`claude-…`,
--                      also as a path or dotted segment: `anthropic/claude-…`, `us.anthropic.claude-…`,
--                      case-insensitive), with 22023 and hint `claude_on_api_meter`, like the
--                      unpriced check. It runs before the unpriced check, so a Claude id that the
--                      price sheet does not list is still named for what it is. Subscription mandates
--                      are not checked (they are where Claude belongs).
--
-- Existing mandates are not rewritten (a mandate is never changed behind the owner's back); an api
-- mandate naming Claude simply cannot get a new key. The checker template names no Claude model since
-- 072. Re-runnable.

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
  v_claude   text[];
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

  -- 082: no Claude model on the API meter (Claude is the subscription's, D2b): neither a model the
  -- price sheet lists under provider anthropic nor any Claude id, priced or not.
  if m.meter = 'api' then
    select coalesce(array_agg(x.model order by x.model), '{}') into v_claude
      from unnest(m.allowed_models) as x(model)
     where x.model ~* '(^|[/.])claude-'
        or exists (select 1 from public.gateway_priced_models g
                    where g.model = x.model and g.provider = 'anthropic');
    if cardinality(v_claude) > 0 then
      raise exception 'mint_mandate_key: Claude model(s) on the api meter: % (Claude runs on the subscription meter only; an api mandate may not name an anthropic or claude-* model)',
        array_to_string(v_claude, ', ')
        using errcode = '22023', hint = 'claude_on_api_meter';
    end if;
  end if;

  -- On the API meter every model must be one the gateway prices (an unpriced model would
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
  'Admin only (is_admin()): mints a gsk_ key for an active, unexpired mandate (scopes {}, agent and mandate set); on the api meter no model may be Claude (provider anthropic in gateway_priced_models, or a claude-* id: 22023, hint claude_on_api_meter) and every allowed model must be in gateway_priced_models (else 22023, hint unpriced_models); audits it and returns {id, key, prefix, name, mandate_id, agent_id, expires_at}. The plaintext is returned once and never stored.';

-- `create or replace` keeps the grants; restated so this file alone says who may call it.
revoke all on function public.mint_mandate_key(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.mint_mandate_key(uuid, text) to authenticated;
