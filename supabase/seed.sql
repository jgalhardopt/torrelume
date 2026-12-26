-- Demo data for development and the end-to-end tests: three projects, about 30 tasks, a few agents.
-- An install does not need it (`npm run setup` creates what the app needs), so `supabase start`,
-- `supabase db push` and the Docker stack never load it. Never run it on a database with real work.
--
--   psql "$SUPABASE_DB_URL" -f supabase/seed.sql
--
-- Re-runnable: every row carries a fixed uuid and `on conflict do nothing`, so tests can link to it.
--
-- It makes nobody the admin by itself. To promote an account that exists and is confirmed, name it:
--   psql "$SUPABASE_DB_URL" -c "select set_config('torrelume.admin_email','you@example.com',false)" -f supabase/seed.sql

begin;

-- 1. admin (optional) --------------------------------------------------------
do $$
declare
  v_email text := nullif(current_setting('torrelume.admin_email', true), '');
begin
  if v_email is null then
    raise notice 'seed: torrelume.admin_email is not set; no account is changed';
  else
    perform public.promote_admin(v_email);   -- raises unless exactly one confirmed account has it
    raise notice 'seed: % is the admin', v_email;
  end if;
end $$;

-- 2. agents ------------------------------------------------------------------
-- 'owner' is the reserved slug of the owner, 'atlas' of the assistant (scripts/setup.mjs makes both).
create temp table seed_agents (like public.agents including defaults) on commit drop;
insert into seed_agents (id, slug, name, kind, hermes_profile, telegram_chat_id, active) values
  ('20000000-0000-4000-8000-000000000001','owner','Owner','human',          null,     null, true),
  ('20000000-0000-4000-8000-000000000002','dev','Developer','ai',         'dev',    null, true),
  ('20000000-0000-4000-8000-000000000003','ops','Operations','ai',        'ops',    null, true),
  ('20000000-0000-4000-8000-000000000004','devops','Infrastructure','ai', 'devops', null, true),
  ('20000000-0000-4000-8000-000000000005','social','Content','ai',        'social', null, true),
  ('20000000-0000-4000-8000-000000000006','atlas','Atlas','ai',           'atlas',  null, true);
insert into public.agents select * from seed_agents on conflict do nothing;

-- 3. projects ---------------------------------------------------------------
insert into public.projects (id, slug, name, summary, context_md, goals_md, status, position_x, position_y) values
  ('10000000-0000-4000-8000-000000000001','control-room','Control room',
   'One screen for projects, tasks and agents',
   'The command surface: canvas of projects, task graph, agent API, Atlas triage.',
   'Admin can run the whole operation from one screen; agents ingest and report through the API.',
   'active', 0, 0),
  ('10000000-0000-4000-8000-000000000002','agent-fleet','Agent fleet',
   'AI workers on their own server',
   'Five workers (developer, operations, infrastructure, content, assistant) behind a reverse proxy.',
   'Every worker can claim, run and report a task without holding a database key.',
   'active', 420, -180),
  ('10000000-0000-4000-8000-000000000003','website','Website',
   'The public site',
   'A static site with a contact form.',
   'Ship the refreshed site with the new copy and a working contact form.',
   'active', 420, 200)
on conflict (id) do nothing;

-- 4. edges ------------------------------------------------------------------
insert into public.project_edges (id, source_id, target_id, kind, label) values
  ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','depends_on','agent API consumer'),
  ('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003','blocks','the content worker publishes the site'),
  ('40000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','relates_to','shared brand tokens')
on conflict (id) do nothing;

-- 5. tasks — 26 top level, every priority and status, past/near/far deadlines
create temp table seed_tasks (like public.tasks including defaults) on commit drop;
insert into seed_tasks
  (id, project_id, title, description_md, status, priority, is_ai_blocker, assignee_type, assignee_id, origin, source, deadline_at, sort_order, idempotency_key)
values
  -- control-room
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Ship the canvas viewport','React Flow canvas with pan, zoom and node density.','in_progress','urgent',false,'ai','20000000-0000-4000-8000-000000000002','ui',null, now() + interval '2 days', 10,'seed:01'),
  ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','Approve the auth flow copy','Atlas needs a decision before wiring the sign-in emails.','blocked','urgent',true,'admin',null,'atlas','atlas', now() - interval '1 day', 20,'seed:02'),
  ('30000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','Task drawer with markdown','','todo','high',false,'ai','20000000-0000-4000-8000-000000000002','ui',null, now() + interval '9 days', 30,'seed:03'),
  ('30000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001','Agent API key rotation','','todo','medium',false,'human','20000000-0000-4000-8000-000000000001','ui',null, null, 40,'seed:04'),
  ('30000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000001','Tune the pulse keyframes','Terracotta pulse reads as urgency, teal as flow.','review','medium',false,'ai','20000000-0000-4000-8000-000000000002','hermes','hermes:dev', now() + interval '30 days', 50,'seed:05'),
  ('30000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000001','Write the Playwright smoke spec','','todo','low',false,'unassigned',null,'ui',null, null, 60,'seed:06'),
  ('30000000-0000-4000-8000-000000000007','10000000-0000-4000-8000-000000000001','Freeze the data model','','done','high',false,'human','20000000-0000-4000-8000-000000000001','ui',null, now() - interval '5 days', 70,'seed:07'),
  ('30000000-0000-4000-8000-000000000008','10000000-0000-4000-8000-000000000001','Compare two orchestrators','Decided: the workers keep their own queue.','cancelled','low',false,'human','20000000-0000-4000-8000-000000000001','ui',null, null, 80,'seed:08'),
  ('30000000-0000-4000-8000-000000000009','10000000-0000-4000-8000-000000000001','Overdue: publish the share-link contract','','todo','high',false,'ai','20000000-0000-4000-8000-000000000002','ui',null, now() - interval '3 days', 90,'seed:09'),
  ('30000000-0000-4000-8000-000000000010','10000000-0000-4000-8000-000000000001','Guest completion webhook','','todo','medium',false,'guest',null,'share','share', now() + interval '21 days',100,'seed:10'),
  -- agent-fleet
  ('30000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000002','Harden the worker bridge','Signed payloads both directions.','in_progress','high',false,'ai','20000000-0000-4000-8000-000000000003','hermes','hermes:ops', now() + interval '4 days', 10,'seed:11'),
  ('30000000-0000-4000-8000-000000000012','10000000-0000-4000-8000-000000000002','Pick the Atlas triage model','Cost vs latency; the agent is waiting on this call.','blocked','urgent',true,'admin',null,'atlas','atlas', now() + interval '1 day', 20,'seed:12'),
  ('30000000-0000-4000-8000-000000000013','10000000-0000-4000-8000-000000000002','Reverse proxy for the worker API','','done','high',false,'ai','20000000-0000-4000-8000-000000000004','hermes','hermes:devops', now() - interval '8 days', 30,'seed:13'),
  ('30000000-0000-4000-8000-000000000014','10000000-0000-4000-8000-000000000002','Fleet health heartbeat','','todo','medium',false,'ai','20000000-0000-4000-8000-000000000004','webhook','n8n', now() + interval '45 days', 40,'seed:14'),
  ('30000000-0000-4000-8000-000000000015','10000000-0000-4000-8000-000000000002','Telegram bot polling loop','','review','medium',false,'ai','20000000-0000-4000-8000-000000000006','atlas','atlas', now() + interval '6 days', 50,'seed:15'),
  ('30000000-0000-4000-8000-000000000016','10000000-0000-4000-8000-000000000002','Retire the legacy cron runner','','todo','low',false,'ai','20000000-0000-4000-8000-000000000003','ui',null, null, 60,'seed:16'),
  ('30000000-0000-4000-8000-000000000017','10000000-0000-4000-8000-000000000002','Server disk pressure alert','Root volume at 88 percent.','todo','urgent',false,'ai','20000000-0000-4000-8000-000000000004','webhook','make', now() - interval '2 hours', 70,'seed:17'),
  ('30000000-0000-4000-8000-000000000018','10000000-0000-4000-8000-000000000002','Document the profile matrix','','inbox','low',false,'unassigned',null,'hermes','hermes:ops', null, 80,'seed:18'),
  -- website
  ('30000000-0000-4000-8000-000000000019','10000000-0000-4000-8000-000000000003','Rebuild the landing hero','','in_progress','high',false,'ai','20000000-0000-4000-8000-000000000005','ui',null, now() + interval '3 days', 10,'seed:19'),
  ('30000000-0000-4000-8000-000000000020','10000000-0000-4000-8000-000000000003','Sign off the new copy','A human has to read it before it goes out.','review','medium',true,'admin',null,'ui',null, now() + interval '7 days', 20,'seed:20'),
  ('30000000-0000-4000-8000-000000000021','10000000-0000-4000-8000-000000000003','Compress the hero imagery','','todo','low',false,'ai','20000000-0000-4000-8000-000000000005','ui',null, now() + interval '60 days', 30,'seed:21'),
  ('30000000-0000-4000-8000-000000000022','10000000-0000-4000-8000-000000000003','Wire the contact form to n8n','','blocked','medium',false,'ai','20000000-0000-4000-8000-000000000003','webhook','n8n', now() - interval '4 days', 40,'seed:22'),
  ('30000000-0000-4000-8000-000000000023','10000000-0000-4000-8000-000000000003','DNS cutover','','done','urgent',false,'human','20000000-0000-4000-8000-000000000001','ui',null, now() - interval '14 days', 50,'seed:23'),
  -- inbox (unfiled)
  ('30000000-0000-4000-8000-000000000024', null,'Unfiled: invoice chase from Make','','inbox','medium',false,'unassigned',null,'webhook','make', null, 10,'seed:24'),
  ('30000000-0000-4000-8000-000000000025', null,'Unfiled: idea — weekly Atlas briefing','','inbox','low',false,'unassigned',null,'atlas','atlas', null, 20,'seed:25'),
  ('30000000-0000-4000-8000-000000000026', null,'Unfiled: urgent password reset for the server','','inbox','urgent',true,'admin',null,'webhook','make', now() + interval '12 hours', 30,'seed:26');

-- 5b. subtasks --------------------------------------------------------------
insert into seed_tasks
  (id, project_id, parent_task_id, title, status, priority, is_ai_blocker, assignee_type, assignee_id, origin, deadline_at, sort_order, idempotency_key)
values
  ('30000000-0000-4000-8000-000000000027','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Node hover and selection states','in_progress','high',false,'ai','20000000-0000-4000-8000-000000000002','ui', now() + interval '2 days', 11,'seed:27'),
  ('30000000-0000-4000-8000-000000000028','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Edge routing for depends_on','todo','medium',false,'ai','20000000-0000-4000-8000-000000000002','ui', now() + interval '5 days', 12,'seed:28'),
  ('30000000-0000-4000-8000-000000000029','10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000011','HMAC helper + replay window','todo','high',false,'ai','20000000-0000-4000-8000-000000000003','hermes', now() + interval '4 days', 11,'seed:29'),
  ('30000000-0000-4000-8000-000000000030','10000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000019','Hero motion pass','todo','low',false,'ai','20000000-0000-4000-8000-000000000005','ui', null, 11,'seed:30');

-- An agent that existed before (setup makes the owner and the assistant) has another id than above.
update seed_tasks t set assignee_id = a.id
  from seed_agents s join public.agents a on a.slug = s.slug
 where s.id = t.assignee_id;
insert into public.tasks select * from seed_tasks on conflict (id) do nothing;

-- 6. the HITL tasks need something for the approvals UI to render ------------
insert into public.approvals (id, task_id, question, options, decision) values
  ('50000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002','Send sign-in codes from noreply@ or from hello@?','["noreply","hello"]'::jsonb,'pending'),
  ('50000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000012','Use the cheap model for triage and escalate only on critical?','["approve","reject"]'::jsonb,'pending')
on conflict (id) do nothing;

insert into public.atlas_decisions (id, task_id, model, verdict, summary, action, channel, notified_at) values
  ('60000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000017','gemini','critical',
   'The server''s root volume is at 88 percent; a full disk stops the workers within a day.',
   'notify','telegram-direct', now() - interval '90 minutes')
on conflict (id) do nothing;

commit;
