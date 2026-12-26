-- Budget windows and spend per project (migrations 052, 071, 087):
--   1. the budget windows are UTC: sentinela_overview (071) and sentinel_briefing's spend (052) start the
--      day at UTC midnight and the month on the 1st in UTC, on a summer night when Lisbon (UTC+1) is
--      already on the next day / month; mandate_spend (087) counts from the UTC day and month;
--   2. what is not a budget stays on the owner's day: the briefing's refused attempts "yesterday" are the
--      day of the zone the caller names (Lisbon here; the default and other zones: 140), and every
--      gateway refusal list names refused_paused;
--   3. spend per project goes through the mandate: one project → that project; several or none → the
--      mandate's own row (slug, project count); only a row with no mandate is "no project".
-- Fixed summer instants (Lisbon is UTC+1 in July), so nothing depends on today's clock except §1's
-- mandate_spend checks, which are relative to now().
begin;
set local search_path = tests, public, extensions;
select plan(31);

select tests.make_agent('test-utc-win') as a_win \gset
select tests.make_agent('test-utc-one') as a_one \gset
select tests.make_agent('test-utc-multi') as a_multi \gset
select tests.make_agent('test-utc-none') as a_none \gset
select tests.make_agent('test-utc-spend') as a_spend \gset
select tests.make_project('test-utc-win') as p_win \gset
select tests.make_project('test-utc-a') as p_a \gset
select tests.make_project('test-utc-b') as p_b \gset
select tests.make_mandate(:'a_win', array[:'p_win']::uuid[], '{project.read}') as m_win \gset
select tests.make_mandate(:'a_one', array[:'p_a']::uuid[], '{project.read}') as m_one \gset
select tests.make_mandate(:'a_multi', array[:'p_a', :'p_b']::uuid[], '{project.read}') as m_multi \gset
select tests.make_mandate(:'a_none', '{}'::uuid[], '{project.read}') as m_none \gset
select tests.make_mandate(:'a_spend', array[:'p_a']::uuid[], '{project.read}') as m_spend \gset

-- Gateway rows as the puller writes them: a mandate, no project. Written directly (superuser).
-- W1 15 Jul 22:30 UTC (Lisbon 23:30 on the 15th)   W2 14 Jul 23:30 UTC (Lisbon 00:30 on the 15th)
-- W3 30 Jun 23:30 UTC (Lisbon 00:30 on 1 July)      W4 15 Jul 23:45 UTC (Lisbon 00:45 on the 16th)
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, meter, provider, cost_eur, source, outcome)
values ('2026-07-15 22:30+00', :'m_win', :'a_win', 'api', 'deepseek', 1, 'gateway', 'ok'),
       ('2026-07-14 23:30+00', :'m_win', :'a_win', 'api', 'deepseek', 2, 'gateway', 'ok'),
       ('2026-06-30 23:30+00', :'m_win', :'a_win', 'api', 'deepseek', 4, 'gateway', 'ok'),
       ('2026-07-15 23:45+00', :'m_win', :'a_win', 'api', 'deepseek', 8, 'gateway', 'ok'),
       -- refused calls: two on Lisbon's 15 July (UTC 14th 23:30 and 23:40), one on Lisbon's 16th
       ('2026-07-14 23:30+00', :'m_win', :'a_win', 'api', 'deepseek', 0, 'gateway', 'refused_mandate'),
       ('2026-07-14 23:40+00', :'m_win', :'a_win', 'api', 'deepseek', 0, 'gateway', 'refused_budget'),
       ('2026-07-15 23:30+00', :'m_win', :'a_win', 'api', 'deepseek', 0, 'gateway', 'refused_rate');

-- 1. budget windows: UTC ---------------------------------------------------------------------------------
-- 23:30 UTC on 15 July = 00:30 on the 16th in Lisbon.
select tests.value_as('service_role', $$select public.sentinela_overview('2026-07-15 23:30+00')::text$$) as ov \gset
select ok((:'ov'::jsonb ->> 'day_start')::timestamptz = '2026-07-15 00:00+00',
          'overview: the day starts at UTC midnight (Lisbon''s would be 15 Jul 23:00 UTC)');
select ok((:'ov'::jsonb ->> 'month_start')::timestamptz = '2026-07-01 00:00+00',
          'overview: the month starts on the 1st at 00:00 UTC');
select is((select format('%s|%s', (p ->> 'today_eur')::numeric(14, 2), (p ->> 'month_eur')::numeric(14, 2))
             from jsonb_array_elements(:'ov'::jsonb #> '{spend,by_mandate}') p where p ->> 'mandate_id' = :'m_win'),
          '1.00|3.00',
          'overview per mandate: today = W1 only (Lisbon would say 0); month = W1 + W2 (not June''s W3, not W4 after now)');
select is((select format('%s|%s', (p ->> 'today_eur')::numeric(14, 2), (p ->> 'month_eur')::numeric(14, 2))
             from jsonb_array_elements(:'ov'::jsonb #> '{spend,by_agent}') p where p ->> 'agent_id' = :'a_win'),
          '1.00|3.00', 'overview per agent: the same UTC windows');

-- 08:30 in Lisbon on 16 July (summer time).
select tests.value_as('service_role', $$select public.sentinel_briefing('2026-07-16 07:30+00', p_time_zone => 'Europe/Lisbon')::text$$) as br \gset
select ok((:'br'::jsonb ->> 'day_start')::timestamptz = '2026-07-16 00:00+00'
          and (:'br'::jsonb ->> 'yesterday_start')::timestamptz = '2026-07-15 00:00+00',
          'briefing: spend "yesterday" is the UTC 15 July');
select ok((:'br'::jsonb ->> 'month_start')::timestamptz = '2026-07-01 00:00+00',
          'briefing: spend "this month" starts on 1 July 00:00 UTC');
select is((select (p ->> 'eur')::numeric(14, 2)
             from jsonb_array_elements(:'br'::jsonb #> '{spend,yesterday,by_agent}') p where p ->> 'agent_id' = :'a_win'),
          9.00, 'briefing yesterday = W1 + W4 (the UTC day; Lisbon''s 15 July would be W2 + W1 = 3)');
select is((select (p ->> 'eur')::numeric(14, 2)
             from jsonb_array_elements(:'br'::jsonb #> '{spend,month,by_agent}') p where p ->> 'agent_id' = :'a_win'),
          11.00, 'briefing month = W1 + W2 + W4 (June''s W3 out)');

-- mandate_spend (087): the gateway's UTC day and month. Rows on either side of each boundary.
select date_trunc('day', now(), 'UTC') as utc_day, date_trunc('month', now(), 'UTC') as utc_month \gset
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, meter, provider, cost_eur, source)
values (:'utc_day'::timestamptz, :'m_spend', :'a_spend', 'api', 'deepseek', 0.5, 'gateway'),
       (:'utc_day'::timestamptz - interval '1 microsecond', :'m_spend', :'a_spend', 'api', 'deepseek', 0.25, 'gateway'),
       (:'utc_month'::timestamptz, :'m_spend', :'a_spend', 'api', 'deepseek', 0.125, 'gateway'),
       (:'utc_month'::timestamptz - interval '1 microsecond', :'m_spend', :'a_spend', 'api', 'deepseek', 2, 'gateway');
select is(tests.value_as('service_role', format($$select public.mandate_spend(%L, 'day')$$, :'m_spend'))::numeric,
          0.5 + case when :'utc_day'::timestamptz = :'utc_month'::timestamptz then 0.125 else 0 end,
          'mandate_spend day: from 00:00 UTC (a call a microsecond before is yesterday''s)');
select is(tests.value_as('service_role', format($$select public.mandate_spend(%L, 'month')$$, :'m_spend'))::numeric,
          0.625 + case when :'utc_day'::timestamptz > :'utc_month'::timestamptz then 0.25 else 0 end,
          'mandate_spend month: from the 1st at 00:00 UTC (last month''s €2 out)');
select ok((select prosrc ~ 'date_trunc\(p_period, now\(\), ''UTC''\)' and prosrc !~ 'Europe/Lisbon'
             from pg_proc where oid = 'public.mandate_spend(uuid, text)'::regprocedure),
          'mandate_spend truncates in UTC, never Europe/Lisbon (087; equal to Lisbon in winter, so read the body)');
select is(coalesce((select array_agg(r order by r)
                      from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel',
                                        'public', 'service_role']) r
                     where has_function_privilege(r, 'public.mandate_spend(uuid, text)', 'EXECUTE')), '{}'),
          array(select w from unnest(array['torrelume_gateway', 'torrelume_sentinel', 'service_role']) w order by w),
          'mandate_spend keeps 042''s grants');

-- 2. not a budget: the refused attempts stay on the Lisbon day ----------------------------------------------
select ok((:'br'::jsonb ->> 'refused_since')::timestamptz = '2026-07-14 23:00+00'
          and (:'br'::jsonb ->> 'refused_until')::timestamptz = '2026-07-15 23:00+00',
          'briefing: refused "yesterday" is Lisbon''s 15 July (14 Jul 23:00 → 15 Jul 23:00 UTC)');
select is((select sum((g ->> 'count')::int)::int
             from jsonb_array_elements(:'br'::jsonb #> '{refused,gateway}') g where g ->> 'mandate_id' = :'m_win'),
          2, 'the two refusals of Lisbon''s 15 July count; the one at 00:30 on the 16th does not (UTC would say 1)');
select is((select string_agg(g ->> 'outcome', ',' order by g ->> 'outcome')
             from jsonb_array_elements(:'br'::jsonb #> '{refused,gateway_by_outcome}') g),
          'refused_budget,refused_mandate', 'by outcome, as text');
select is((:'br'::jsonb #>> '{refused,gateway_total}')::int, 2, 'gateway_total over the same Lisbon day');
select is((select count(*)::int
             from regexp_matches(pg_get_functiondef('public.sentinel_briefing(timestamptz, integer, text)'::regprocedure),
                                 'u\.outcome::text in \(''refused_budget'', ''refused_rate'', ''refused_mandate'', ''refused_paused''\)', 'g')),
          3, 'every gateway refusal list names refused_paused, compared as text (works before 085)');
select is((select count(*)::int
             from regexp_matches(pg_get_functiondef('public.sentinel_briefing(timestamptz, integer, text)'::regprocedure),
                                 '''refused_mandate''\)', 'g')),
          0, 'no list stops at refused_mandate');

-- 3. spend per project through the mandate -----------------------------------------------------------------
-- A1 m_one (one project, A) no project → A · A5 m_one with A named → A · A2 m_multi with B named → B
-- A3 m_multi (A and B) no project → the mandate's own row · A4 m_none (no project) → its own row
-- A6 no mandate (a provider report) → "no project"
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, project_id, meter, provider, cost_eur, source)
values ('2026-07-10 12:00+00', :'m_one', :'a_one', null, 'api', 'deepseek', 1, 'gateway'),
       ('2026-07-10 12:01+00', :'m_one', :'a_one', :'p_a', 'api', 'deepseek', 0.0625, 'gateway'),
       ('2026-07-10 12:02+00', :'m_multi', :'a_multi', :'p_b', 'api', 'deepseek', 0.5, 'gateway'),
       ('2026-07-10 12:03+00', :'m_multi', :'a_multi', null, 'api', 'deepseek', 0.25, 'gateway'),
       ('2026-07-10 12:04+00', :'m_none', :'a_none', null, 'api', 'deepseek', 0.125, 'gateway'),
       ('2026-07-10 12:05+00', null, null, null, 'api', 'deepseek', 0.03125, 'provider_report');
select tests.value_as('service_role', $$select public.sentinela_overview('2026-07-15 23:30+00')::text$$) as ov2 \gset
select tests.value_as('service_role', $$select public.sentinel_briefing('2026-07-16 07:30+00', p_time_zone => 'Europe/Lisbon')::text$$) as br2 \gset

select is((select format('%s|%s', p ->> 'name', (p ->> 'month_eur')::numeric(14, 4))
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p where p ->> 'project_id' = :'p_a'),
          'Test test-utc-a|1.0625',
          'overview: a mandate with one project → that project, merged with the rows that named it');
select ok((select (p -> 'mandate_id') = 'null'::jsonb
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p where p ->> 'project_id' = :'p_a'),
          'that row is a project row (no mandate_id)');
select is((select (p ->> 'month_eur')::numeric(14, 4)
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p where p ->> 'project_id' = :'p_b'),
          0.5000, 'a row that names its project keeps it, even on a mandate with several');
select is((select format('%s|%s|%s|%s', p -> 'project_id', p ->> 'mandate_slug', p ->> 'mandate_projects',
                         (p ->> 'month_eur')::numeric(14, 4))
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p where p ->> 'mandate_id' = :'m_multi'),
          'null|test-utc-multi|2|0.2500',
          'a mandate with several projects is its own row: its agent''s slug and how many projects');
select is((select format('%s|%s', p ->> 'mandate_projects', (p ->> 'month_eur')::numeric(14, 4))
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p where p ->> 'mandate_id' = :'m_none'),
          '0|0.1250', 'a mandate with no project is its own row too (never "no project")');
select is((select count(*)::int from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p
            where p ->> 'mandate_id' in (:'m_one', :'m_win')),
          0, 'a mandate with exactly one project never gets a row of its own');
select is((select format('%s|%s', p ->> 'today_eur', (p ->> 'month_eur')::numeric(14, 2))
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p where p ->> 'project_id' = :'p_win'),
          '1.00000000|3.00', 'the window rows of §1 land on m_win''s only project, with the same UTC windows');
select is((select (p ->> 'month_eur')::numeric(14, 5)
             from jsonb_array_elements(:'ov2'::jsonb #> '{spend,by_project}') p
            where p -> 'project_id' = 'null'::jsonb and p -> 'mandate_id' = 'null'::jsonb),
          0.03125, 'only spend with no mandate at all stays "no project"');

select is((select (p ->> 'eur')::numeric(14, 4)
             from jsonb_array_elements(:'br2'::jsonb #> '{spend,month,by_project}') p where p ->> 'project_id' = :'p_a'),
          1.0625, 'briefing: the same attribution (one project → that project)');
select is((select format('%s|%s|%s', p ->> 'mandate_slug', p ->> 'mandate_projects', (p ->> 'eur')::numeric(14, 4))
             from jsonb_array_elements(:'br2'::jsonb #> '{spend,month,by_project}') p where p ->> 'mandate_id' = :'m_multi'),
          'test-utc-multi|2|0.2500', 'briefing: a mandate with several projects is its own row');
select is((select (p ->> 'eur')::numeric(14, 4)
             from jsonb_array_elements(:'br2'::jsonb #> '{spend,month,by_project}') p where p ->> 'mandate_id' = :'m_none'),
          0.1250, 'briefing: a mandate with no project is its own row');
select is((select (p ->> 'eur')::numeric(14, 2)
             from jsonb_array_elements(:'br2'::jsonb #> '{spend,yesterday,by_project}') p where p ->> 'project_id' = :'p_win'),
          9.00, 'briefing yesterday per project: m_win''s UTC 15 July on its only project');
select is((select (p ->> 'eur')::numeric(14, 5)
             from jsonb_array_elements(:'br2'::jsonb #> '{spend,month,by_project}') p
            where p -> 'project_id' = 'null'::jsonb and p -> 'mandate_id' = 'null'::jsonb),
          0.03125, 'briefing: only the row without a mandate is "no project"');

select * from finish();
rollback;
