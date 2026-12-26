-- 140 — sentinel_briefing's p_time_zone: "refused attempts yesterday" is the calendar day before
-- p_now in the zone the caller names, 23 or 25 hours long when the clocks change; the default is UTC; the
-- spend windows stay UTC whatever the zone; one function only, service_role only. Fixed instants.
begin;
set local search_path = tests, public, extensions;
select plan(12);

create function pg_temp.windows(p_args text) returns text language sql as $$
  select format('%s %s', to_char((b ->> 'refused_since')::timestamptz at time zone 'UTC', 'MM-DD HH24:MI'),
                         to_char((b ->> 'refused_until')::timestamptz at time zone 'UTC', 'MM-DD HH24:MI'))
    from (select tests.value_as('service_role',
                   format('select public.sentinel_briefing(%s)::text', p_args))::jsonb as b) x;
$$;

select is(pg_temp.windows($$'2026-07-16 07:30+00'$$), '07-15 00:00 07-16 00:00',
          'no zone named: the UTC day');
select is(pg_temp.windows($$'2026-07-16 07:30+00', p_time_zone => 'Europe/Lisbon'$$), '07-14 23:00 07-15 23:00',
          'Europe/Lisbon in summer: as before this migration');
select is(pg_temp.windows($$'2026-07-16 07:30+00', p_time_zone => 'America/New_York'$$), '07-15 04:00 07-16 04:00',
          'a zone behind UTC');
select is(pg_temp.windows($$'2026-07-16 02:00+00', p_time_zone => 'America/New_York'$$), '07-14 04:00 07-15 04:00',
          'still the evening before in New York: yesterday is the 14th there');
select is(pg_temp.windows($$'2026-07-16 20:00+00', p_time_zone => 'Asia/Kolkata'$$), '07-15 18:30 07-16 18:30',
          'a zone ahead of UTC with a half hour');
select is(pg_temp.windows($$'2026-03-30 07:30+00', p_time_zone => 'Europe/Lisbon'$$), '03-29 00:00 03-29 23:00',
          'the day the clocks go forward is 23 hours');
select is(pg_temp.windows($$'2026-10-26 07:30+00', p_time_zone => 'Europe/Lisbon'$$), '10-24 23:00 10-26 00:00',
          'the day the clocks go back is 25 hours');

select is((select format('%s %s', to_char((b ->> 'day_start')::timestamptz at time zone 'UTC', 'MM-DD HH24:MI'),
                                  to_char((b ->> 'month_start')::timestamptz at time zone 'UTC', 'MM-DD HH24:MI'))
             from (select tests.value_as('service_role',
                     $$select public.sentinel_briefing('2026-07-16 07:30+00', p_time_zone => 'America/New_York')::text$$)::jsonb as b) x),
          '07-16 00:00 07-01 00:00', 'the spend windows are budgets: UTC, whatever the zone');

select is(tests.sqlstate_as('service_role', $$select public.sentinel_briefing(p_time_zone => 'Mars/Olympus')$$),
          '22023', 'an unknown zone is refused');
select is(tests.sqlstate_as('service_role', $$select public.sentinel_briefing(p_time_zone => null)$$),
          '22023', 'and so is null');
select is((select count(*)::int from pg_proc where proname = 'sentinel_briefing' and pronamespace = 'public'::regnamespace),
          1, 'one function: a call that names only p_now is not ambiguous');
select is(tests.sqlstate_as('authenticated', $$select public.sentinel_briefing(p_time_zone => 'UTC')$$),
          '42501', 'not callable from a browser session');

select * from finish();
rollback;
