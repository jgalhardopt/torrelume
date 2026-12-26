-- Budget days and months are UTC, so the database and the gateway count the same windows.
-- ADR-0021 D2.1 · docs/01-DATA-MODEL.md §9.14.7
--
-- The gateway enforces a mandate's € budgets as a copy on its Bifrost virtual key, and Bifrost's
-- calendar-aligned budgets reset at 00:00 UTC. 042's mandate_spend counted from the day and month in
-- Europe/Lisbon, which in summer start an hour earlier: between 23:00 and 24:00 UTC the database and
-- the gateway disagreed about which day a call counted for. Every budget window now starts at UTC
-- midnight and on the 1st of the UTC month: this function, the sentinel's spend query
-- (src/lib/sentinel/pg-store.ts), sentinela_overview (071) and sentinel_briefing's spend (052).
-- What is not a budget stays on the owner's local day: the 6-messages-a-day alert cap, the
-- out-of-mandate daily refusal count, the briefing's refused attempts and its morning schedule.
--
--   mandate_spend   redefined with 042's signature, grants and checks; only the window changes
--                   (date_trunc(p_period, now(), 'UTC') instead of 'Europe/Lisbon').
--
-- Re-runnable.

create or replace function public.mandate_spend(
  p_mandate_id uuid,
  p_period     text default 'month'
) returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
  v_sum   numeric;
begin
  if p_mandate_id is null then
    raise exception 'mandate_spend: a mandate is required' using errcode = '22023';
  end if;
  if p_period is null or p_period not in ('day', 'month') then
    raise exception 'mandate_spend: period must be day or month, not %', p_period using errcode = '22023';
  end if;
  -- A budget window: the UTC day or month, the gateway's own.
  v_since := date_trunc(p_period, now(), 'UTC');

  select coalesce(sum(u.cost_eur), 0)::numeric(14, 8) into v_sum
    from public.usage_ledger u
   where u.mandate_id = p_mandate_id
     and u.meter = 'api'
     and u.occurred_at >= v_since;
  return v_sum;
end;
$$;

comment on function public.mandate_spend(uuid, text) is
  '€ spent on the api meter by one mandate since the start of the current UTC day or month (the gateway''s budget windows). service_role, torrelume_gateway and torrelume_sentinel.';

-- 042's grants, restated (create or replace keeps them; this makes the file stand on its own).
revoke all on function public.mandate_spend(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.mandate_spend(uuid, text) to service_role, torrelume_gateway, torrelume_sentinel;
