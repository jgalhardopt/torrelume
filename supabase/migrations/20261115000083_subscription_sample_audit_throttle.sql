-- Plan-usage samples write at most one `allowed` audit row per mandate per hour.
-- ADR-0021 D2b, D6 · docs/01-DATA-MODEL.md §9.14.12
--
-- The Claude Code status line (integrations/claude-code) sends a window sample about once a minute per
-- machine, so 061's one `allowed` audit row per sample was up to 1,440 rows a day per machine that say
-- nothing the ledger does not: the samples themselves are the `usage_ledger` rows (source
-- claude_statusline, one per mandate per minute). Now:
--
--   * every refusal is still audited, one row each (key stage and event stage, unchanged);
--   * the `allowed` row is written at most once per mandate per rolling hour: only when the mandate
--     has no `allowed` hooks.subscription_sample row in the last hour. Its metadata adds
--     `audit: "first_in_hour"` so a reader knows later samples of that hour are in the ledger only.
--     An advisory lock per mandate makes the check-then-write atomic (two samples of one mandate
--     at once cannot both write it). The look-up uses audit_log_mandate_idx (038).
--
-- agent_record_subscription_sample is redefined with 061's signature, grants and result; the body
-- is 061's (its `not_sample_source` check included) except the block marked `083:`. Re-runnable.

create or replace function public.agent_record_subscription_sample(
  p_key_hash            text,
  p_five_hour_pct       numeric default null,
  p_seven_day_pct       numeric default null,
  p_five_hour_resets_at timestamptz default null,
  p_seven_day_resets_at timestamptz default null,
  p_observed_at         timestamptz default null,
  p_request_id          text default null,
  p_ip                  inet default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_audit_every constant interval := interval '1 hour';
  v_auth   jsonb := public.agent_key_check(p_key_hash);
  v_ident  jsonb;
  m        public.mandates%rowtype;
  v_reason text;
  v_ext    text;
  v_id     bigint;
  v_dup    boolean := false;
begin
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    if v_auth ->> 'reason' <> 'unknown_key' then
      perform public.agent_audit(v_auth, 'hooks.subscription_sample', 'refused', v_auth ->> 'reason',
                                 null, null, p_request_id, '{}'::jsonb, p_ip);
    end if;
    return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason', 'stage', 'key');
  end if;

  select * into m from public.mandates where id = (v_auth ->> 'mandate_id')::uuid;
  v_ident := jsonb_build_object('key_prefix', v_auth ->> 'key_prefix', 'mandate_id', m.id,
                                'agent_id', m.agent_id, 'agent_slug', v_auth ->> 'agent_slug');

  -- NaN compares greater than every number in Postgres and ±Infinity is a numeric too (PG 14+), so
  -- each is named explicitly before the range check.
  if m.meter <> 'subscription' then
    v_reason := 'meter_not_subscription';
  -- The plan's window shares come from the owner's own sessions only (the mac_sessions template). A
  -- mandate from any other template (ci_claude, a hand-made one) is refused, so a CI runner's or a
  -- leaked key's numbers can never steer the window rule (mandates.role = the template it was
  -- made from, 039).
  elsif m.role is distinct from 'mac_sessions' then
    v_reason := 'not_sample_source';
  elsif p_five_hour_pct is null and p_seven_day_pct is null then
    v_reason := 'empty_sample';
  elsif p_five_hour_pct is not null
        and (p_five_hour_pct = 'NaN'::numeric or p_five_hour_pct < 0 or p_five_hour_pct > 100) then
    v_reason := 'invalid_five_hour_pct';
  elsif p_seven_day_pct is not null
        and (p_seven_day_pct = 'NaN'::numeric or p_seven_day_pct < 0 or p_seven_day_pct > 100) then
    v_reason := 'invalid_seven_day_pct';
  elsif p_observed_at is null or p_observed_at < now() - interval '2 minutes'
        or p_observed_at > now() + interval '1 minute' then
    v_reason := 'invalid_observed_at';
  elsif p_five_hour_resets_at is not null
        and (p_five_hour_resets_at < now() - interval '15 minutes'
             or p_five_hour_resets_at > now() + interval '5 hours 15 minutes') then
    v_reason := 'invalid_five_hour_resets_at';
  elsif p_seven_day_resets_at is not null
        and (p_seven_day_resets_at < now() - interval '15 minutes'
             or p_seven_day_resets_at > now() + interval '7 days 1 hour') then
    v_reason := 'invalid_seven_day_resets_at';
  elsif p_request_id is not null and char_length(p_request_id) not between 1 and 128 then
    v_reason := 'invalid_request_id';
  end if;

  if v_reason is not null then
    perform public.agent_audit(v_auth, 'hooks.subscription_sample', 'refused', v_reason, null,
                               'mandate:' || m.id, p_request_id, '{}'::jsonb, p_ip);
    return v_ident || jsonb_build_object('ok', false, 'reason', v_reason, 'stage', 'event');
  end if;

  v_ext := 'statusline:' || m.id || ':' || floor(extract(epoch from p_observed_at) / 60)::bigint;

  insert into public.usage_ledger (
    occurred_at, mandate_id, agent_id, project_id, meter, provider, model,
    five_hour_pct, seven_day_pct, resets_at, seven_day_resets_at, source, external_id
  ) values (
    p_observed_at, m.id, m.agent_id, null, 'subscription', 'anthropic', null,
    round(p_five_hour_pct, 2), round(p_seven_day_pct, 2), p_five_hour_resets_at, p_seven_day_resets_at,
    'claude_statusline', v_ext
  )
  on conflict (source, external_id) where external_id is not null do nothing
  returning id into v_id;

  if v_id is null then
    v_dup := true;
    select u.id into v_id from public.usage_ledger u
     where u.source = 'claude_statusline' and u.external_id = v_ext;
  end if;

  -- 083: the allowed row at most once per mandate per rolling hour (the samples are the ledger's).
  perform pg_advisory_xact_lock(hashtextextended('torrelume.subscription_sample_audit:' || m.id, 0));
  if not exists (select 1 from public.audit_log a
                  where a.actor_mandate_id = m.id
                    and a.occurred_at > now() - c_audit_every
                    and a.action = 'hooks.subscription_sample'
                    and a.outcome = 'allowed') then
    perform public.agent_audit(v_auth, 'hooks.subscription_sample', 'allowed', null, null,
                               'usage_ledger:' || v_id, p_request_id,
                               jsonb_strip_nulls(jsonb_build_object(
                                 'five_hour_pct', round(p_five_hour_pct, 2),
                                 'seven_day_pct', round(p_seven_day_pct, 2),
                                 'duplicate', v_dup,
                                 'audit', 'first_in_hour')),
                               p_ip);
  end if;

  return v_ident || jsonb_build_object('ok', true, 'recorded', not v_dup, 'duplicate', v_dup,
                                       'ledger_id', v_id);
end;
$$;

comment on function public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet) is
  'service_role only, /api/hooks/claude-code subscription_sample: one usage_ledger row (meter subscription, source claude_statusline, provider anthropic, no €) with the 5-hour / 7-day shares and resets, for a mac_sessions mandate on the subscription meter only (any other template: not_sample_source); NaN/range/time-window checks; ≤ 1 row per mandate per minute of observation (external_id). {ok, recorded, duplicate, ledger_id, key_prefix, mandate_id, agent_id, agent_slug} or {ok:false, reason, stage}. Every refusal audited; the allowed audit row at most once per mandate per hour (metadata audit = first_in_hour), the samples themselves being the ledger rows.';

-- `create or replace` keeps 061's grants; restated so this file alone says who may call it.
revoke all on function public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)
  from public, anon, authenticated, service_role;
grant execute on function public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)
  to service_role;
