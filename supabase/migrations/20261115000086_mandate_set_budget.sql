-- "Edit budget": the owner changes an api mandate's € per day, € per month and tokens per minute.
-- ADR-0021 D1/D2.1/D4 · docs/01-DATA-MODEL.md §9.14.13
--
--   mandate_set_budget(mandate, € day, € month, tokens/min, note?)   authenticated (is_admin), audited
--
-- Why: resuming a mandate the sentinel paused at its day cap did nothing useful (the gateway still
-- answered 402 and the sentinel paused it again within a minute), and there was no way to raise a
-- budget from the page. Now the resume dialog warns with the numbers and offers this editor first.
--
-- The flow (src/actions/mandates.ts `setMandateBudget`): this RPC on the owner's cookie session → PUT the
-- mandate's Bifrost virtual key with the full `budgets` list and `rate_limit`
-- (src/lib/sentinel/gateway-grant.ts `setVirtualKeyLimits`). The database is the truth: if the PUT
-- fails, the change stays here and the reconciler disables the key (budgets differ, `key_budget`)
-- until a later save brings the gateway in line. **Nothing here, and nothing in that action,
-- re-enables a key or resumes a mandate**: a paused mandate stays paused until the owner resumes it.
--
-- Checks, the mandates table's own (039) plus what the gateway sync needs:
--   * the caller is the admin (`is_admin()`), else 42501 raised (like mandate_resume, 071);
--   * an `api` mandate (`not_api_meter`), not revoked (`mandate_revoked`), not expired by status or
--     clock (`mandate_expired`: extend first, as for resume);
--   * each € figure null (= no cap at that grain) or ≥ 0, never NaN or ±Infinity, at most
--     99 999 999 and at most 4 decimals (`numeric(12,4)` would round it silently, and the gateway
--     copy must equal the stored figure to the last decimal) → else `invalid_budget`;
--   * a day or a month cap (`mandates_api_capped`) → else `budget_missing`;
--   * run ≤ day ≤ month, run ≤ month with the mandate's own `eur_per_run`, which this RPC does not
--     change (`mandates_budget_order`) → else `budget_order`;
--   * tokens per minute required and > 0 → else `invalid_tokens_per_minute`: the table allows null,
--     but the gateway copy is replaced by this edit, so an api mandate edited here always names its
--     rate limit (never left to whatever the key had);
--   * a note of at most 500 characters → else `invalid_note`.
-- Refusals of a check are *returned* as {"ok": false, "reason": …} with a `refused` audit row (an
-- exception would roll the audit row back). The same figures again → {ok, changed:false}, no write
-- and no audit row (the app syncs the gateway anyway: a repeat save repairs a failed PUT).
--
-- One `mandate.budget_set` audit row (actor owner) carries the old and the new figures and the note;
-- the mandates trigger (039) writes its own `mandate.update` row for the column change, as for every
-- other edit. Returns {ok, changed, mandate_id, agent_id, status, meter, gateway_key_id, eur_per_run,
-- old: {eur_per_day, eur_per_month, tokens_per_minute}, new: {…}}.
--
-- **The owner's alone** (ADR-0021 D4: the sentinel can pause and revoke, never grant; raising a budget is
-- a grant): EXECUTE to authenticated only; the sentinel, the gateway role, service_role and anon
-- have none. On the function allowlist of supabase/hardening/harden-supabase-admin.sql; without that,
-- its repair would revoke the grant made here. Re-runnable (`create or replace`).

-- 1. mandate_set_budget ------------------------------------------------------------------------------
create or replace function public.mandate_set_budget(
  p_mandate_id        uuid,
  p_eur_per_day       numeric,
  p_eur_per_month     numeric,
  p_tokens_per_minute integer,
  p_note              text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m        public.mandates%rowtype;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_reason text;
  v_old    jsonb;
  v_new    jsonb;
begin
  if not public.is_admin() then
    raise exception 'mandate_set_budget: an admin session is required' using errcode = '42501';
  end if;

  if v_note is not null and char_length(v_note) > 500 then
    v_reason := 'invalid_note';
  else
    select * into m from public.mandates where id = p_mandate_id for update;
    if not found then
      v_reason := 'not_found';
    elsif m.meter <> 'api' then
      v_reason := 'not_api_meter';
    elsif m.status = 'revoked' then
      v_reason := 'mandate_revoked';
    elsif m.status = 'expired' or m.expires_at <= now() then
      v_reason := 'mandate_expired';
    -- NaN compares greater than every number and 'Infinity' is above the cap, so `<= 99999999`
    -- refuses both; the NaN test is spelled out anyway (039's rule).
    elsif (p_eur_per_day is not null
           and (p_eur_per_day = 'NaN'::numeric or p_eur_per_day < 0 or p_eur_per_day > 99999999
                or p_eur_per_day <> round(p_eur_per_day, 4)))
       or (p_eur_per_month is not null
           and (p_eur_per_month = 'NaN'::numeric or p_eur_per_month < 0 or p_eur_per_month > 99999999
                or p_eur_per_month <> round(p_eur_per_month, 4))) then
      v_reason := 'invalid_budget';
    elsif p_eur_per_day is null and p_eur_per_month is null then
      v_reason := 'budget_missing';
    elsif (p_eur_per_day is not null and p_eur_per_month is not null and p_eur_per_day > p_eur_per_month)
       or (m.eur_per_run is not null and p_eur_per_day is not null and m.eur_per_run > p_eur_per_day)
       or (m.eur_per_run is not null and p_eur_per_month is not null and m.eur_per_run > p_eur_per_month) then
      v_reason := 'budget_order';
    elsif p_tokens_per_minute is null or p_tokens_per_minute <= 0 then
      v_reason := 'invalid_tokens_per_minute';
    end if;
  end if;

  if v_reason is not null then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'mandate.budget_set', 'mandate:' || coalesce(p_mandate_id::text, 'null'), 'refused', v_reason,
            -- The figures asked for, as text: NaN and ±Infinity have no jsonb number.
            jsonb_build_object('mandate_id', p_mandate_id, 'note', left(v_note, 500),
                               'to', jsonb_build_object('eur_per_day', p_eur_per_day::text,
                                                        'eur_per_month', p_eur_per_month::text,
                                                        'tokens_per_minute', p_tokens_per_minute)));
    return jsonb_build_object('ok', false, 'reason', v_reason, 'mandate_id', p_mandate_id);
  end if;

  v_old := jsonb_build_object('eur_per_day', m.eur_per_day, 'eur_per_month', m.eur_per_month,
                              'tokens_per_minute', m.tokens_per_minute);

  if m.eur_per_day is not distinct from p_eur_per_day
     and m.eur_per_month is not distinct from p_eur_per_month
     and m.tokens_per_minute is not distinct from p_tokens_per_minute then
    return jsonb_build_object('ok', true, 'changed', false, 'mandate_id', m.id, 'agent_id', m.agent_id,
                              'status', m.status, 'meter', m.meter, 'gateway_key_id', m.gateway_key_id,
                              'eur_per_run', m.eur_per_run, 'old', v_old, 'new', v_old);
  end if;

  -- The mandates trigger (039) writes the `mandate.update` row (from/to per column) as the owner.
  update public.mandates
     set eur_per_day = p_eur_per_day,
         eur_per_month = p_eur_per_month,
         tokens_per_minute = p_tokens_per_minute
   where id = m.id
  returning * into m;

  v_new := jsonb_build_object('eur_per_day', m.eur_per_day, 'eur_per_month', m.eur_per_month,
                              'tokens_per_minute', m.tokens_per_minute);

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mandate.budget_set', 'mandate:' || m.id, 'allowed',
          jsonb_build_object('mandate_id', m.id, 'agent_id', m.agent_id, 'status', m.status,
                             'from', v_old, 'to', v_new, 'note', v_note));

  return jsonb_build_object('ok', true, 'changed', true, 'mandate_id', m.id, 'agent_id', m.agent_id,
                            'status', m.status, 'meter', m.meter, 'gateway_key_id', m.gateway_key_id,
                            'eur_per_run', m.eur_per_run, 'old', v_old, 'new', v_new);
end;
$$;

comment on function public.mandate_set_budget(uuid, numeric, numeric, integer, text) is
  'Admin only (is_admin(), ADR-0021 D1/D4): sets eur_per_day, eur_per_month and tokens_per_minute of a live (active or paused, unexpired) api mandate, with a mandate.budget_set audit row (old and new figures, the owner''s note) next to the trigger''s mandate.update row. The same figures → {ok, changed:false}, no write. Refusals returned and audited: not_found, not_api_meter, mandate_revoked, mandate_expired, invalid_budget (NaN, ±Infinity, < 0, > 99 999 999, more than 4 decimals), budget_missing (no day and no month cap), budget_order (run ≤ day ≤ month), invalid_tokens_per_minute (null or ≤ 0), invalid_note (> 500). Never resumes a mandate or enables a key. Returns {ok, changed, mandate_id, agent_id, status, meter, gateway_key_id, eur_per_run, old, new}. The sentinel, the gateway and service_role cannot call it.';

-- 2. grants --------------------------------------------------------------------------------------------
revoke all on function public.mandate_set_budget(uuid, numeric, numeric, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.mandate_set_budget(uuid, numeric, numeric, integer, text) to authenticated;
