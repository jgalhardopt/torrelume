-- ADR-0032 D14 — who reads and writes which table, against one written expectation.
--
-- The JSON below is the expectation: the starting roles, the part each table belongs to, and what "write" on that
-- part allows. The demo's store is to be checked against the same text, so keep it valid JSON
-- between its two dollar-quote marks.
--
-- Every role gets its rights on project A only, and is tried on a row of A, a row of B and, where a table has them, a
-- row that belongs to no project. A table that is in neither list fails the test: decide who reads it.
begin;
set local search_path = tests, public, extensions;

create temp table matrix (doc jsonb) on commit drop;
insert into matrix values ($matrix$
{
  "roles": {
    "lead":     { "lead": true,  "work": "write", "docs": "write", "clients": "write", "money": "none" },
    "team":     { "lead": false, "work": "write", "docs": "write", "clients": "none",  "money": "none" },
    "accounts": { "lead": false, "work": "read",  "docs": "read",  "clients": "read",  "money": "write" },
    "reader":   { "lead": false, "work": "read",  "docs": "read",  "clients": "none",  "money": "none" },
    "clients":  { "lead": false, "work": "none",  "docs": "none",  "clients": "write", "money": "none" },
    "papers":   { "lead": false, "work": "none",  "docs": "write", "clients": "none",  "money": "none" },
    "base":     { "lead": false, "work": "none",  "docs": "none",  "clients": "none",  "money": "none" }
  },
  "tables": {
    "projects":                { "part": "base",    "write": ["update"] },
    "project_phase_history":   { "part": "base",    "write": [] },
    "project_tags":            { "part": "base",    "write": [] },
    "tags":                    { "part": "base",    "write": [] },
    "board_projects":          { "part": "base",    "write": [] },
    "boards":                  { "part": "base",    "write": [] },
    "project_edges":           { "part": "base",    "write": [] },
    "tasks":                   { "part": "work",    "write": ["insert", "update"] },
    "task_events":             { "part": "work",    "write": [] },
    "task_attachments":        { "part": "work",    "write": [] },
    "approvals":               { "part": "work",    "write": [] },
    "calendar_events":         { "part": "work",    "write": [] },
    "project_notes":           { "part": "docs",    "write": ["insert", "update", "delete"], "own": true },
    "reports":                 { "part": "docs",    "write": [] },
    "project_links":           { "part": "docs",    "write": ["insert", "update", "delete"] },
    "project_repos":           { "part": "docs",    "write": [] },
    "project_contacts":        { "part": "clients", "write": ["insert", "update", "delete"] },
    "contacts":                { "part": "clients", "write": ["insert", "update"] },
    "contact_emails":          { "part": "clients", "write": ["insert", "update", "delete"] },
    "organizations":           { "part": "clients", "write": ["insert", "update"] },
    "organization_domains":    { "part": "clients", "write": [] },
    "interactions":            { "part": "clients", "write": ["insert", "update", "delete"], "own": true },
    "interaction_contacts":    { "part": "clients", "write": ["insert", "delete"], "own": true },
    "interaction_transcripts": { "part": "clients", "write": ["insert"], "own": true },
    "project_money":           { "part": "money",   "write": ["insert", "update", "delete"] },
    "project_money_lines":     { "part": "money",   "write": ["insert", "update", "delete"] }
  },
  "special": {
    "calendar_event_contacts": "needs Work and Clients",
    "regions": "whoever has access to every project",
    "profiles": "one's own row"
  },
  "owner_only": [
    "access_grants", "agent_receipts", "agent_sessions", "agents", "api_keys", "app_settings", "archive_purge_queue",
    "atlas_call_confirms", "atlas_call_handoffs", "atlas_calls", "atlas_decisions", "atlas_money_shown", "audit_log", "cron_heartbeats",
    "gateway_priced_models", "torrelume_bot_messages", "torrelume_bot_nonces", "torrelume_bot_state", "mail_accounts",
    "mail_agent_accounts", "mail_digests", "mail_grant_uses", "mail_grants", "mail_message_tags", "mail_outbox",
    "mail_rule_cursors", "mail_rules", "mail_tags", "mandate_templates", "mandates", "sentinel_events",
    "service_heartbeats", "share_links", "team_members", "teams", "usage_ledger"
  ]
}
$matrix$);

create temp view roles as
  select r.key as role, r.value as levels from matrix, jsonb_each(doc -> 'roles') r;
create temp view tabs as
  select t.key as tab, t.value ->> 'part' as part, t.value -> 'write' as writes,
         coalesce((t.value ->> 'own')::boolean, false) as own
    from matrix, jsonb_each(doc -> 'tables') t;

select plan((select 3 * count(*)::int from roles, tabs) + (select 4 * count(*)::int from tabs) + 24);

-- 1. every table has a decision ----------------------------------------------------------------------------
create temp view decided as
  select tab as name from tabs
  union all select jsonb_object_keys(doc -> 'special') from matrix
  union all select jsonb_array_elements_text(doc -> 'owner_only') from matrix;

select is((select array_agg(c.relname::text order by c.relname) from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
              and c.relname not in (select name from decided)), null,
          'every table in public is in the matrix: a new one needs a decision about who reads it');
select is((select array_agg(d.name order by d.name) from decided d
            where to_regclass('public.' || d.name) is null), null, 'the matrix names no table that is gone');
select is((select array_agg(distinct p.tablename::text) from pg_policies p
            where p.schemaname = 'public' and p.policyname like 'member%'
              and p.tablename in (select jsonb_array_elements_text(doc -> 'owner_only') from matrix)), null,
          'no owner-only table has a member policy');
select is((select array_agg(distinct p.tablename::text order by p.tablename::text) from pg_policies p
            where p.schemaname = 'public' and p.policyname like 'member%' and p.cmd in ('INSERT', 'UPDATE', 'ALL')
              and not exists (select 1 from pg_trigger t
                               where t.tgrelid = ('public.' || p.tablename)::regclass and t.tgname = 'a_member_write'
                                 and t.tgenabled = 'O')), null,
          'every table that a person may write has the column guard');
select is((select array_agg(distinct p.tablename || '.' || p.policyname) from pg_policies p
            where p.schemaname = 'public' and p.policyname like 'member%' and p.roles <> '{authenticated}'), null,
          'member policies are for signed-in people only');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and policyname like '%member%'), 0,
          'nobody but the owner reaches the file store without the server');
select is((select array_agg(c.relname::text) from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'
              and not coalesce(c.reloptions::text like '%security_invoker=on%', false)), null,
          'every view answers with the rights of whoever reads it');
-- Realtime sends a DELETE to every subscriber without asking a policy; it carries the primary key.
select is((select array_agg(pt.tablename || '.' || a.attname) from pg_publication_tables pt
             join pg_class c on c.relname = pt.tablename and c.relnamespace = 'public'::regnamespace
             join pg_index i on i.indrelid = c.oid and i.indisprimary
             join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
            where pt.pubname = 'supabase_realtime' and a.atttypid <> 'uuid'::regtype), null,
          'the key of every published table is made of ids and says nothing else');

-- 2. the people and the rows -------------------------------------------------------------------------------
select tests.make_user('matrix-owner@test.local', true) as owner_id \gset
select tests.make_project('matrix-a') as a \gset
select tests.make_project('matrix-a2') as a2 \gset
select tests.make_project('matrix-b') as b \gset
select tests.make_agent('matrix-agent') as agent_id \gset

create temp table people (role text primary key, id uuid not null) on commit drop;
insert into people select role, tests.make_user('matrix-' || role || '@test.local', false) from roles;
insert into people values
  ('nobody', tests.make_user('matrix-nobody@test.local', false)),       -- a member without a grant
  ('viewer', tests.make_user('matrix-viewer@test.local', false)),       -- signed in, never invited, with a grant
  ('closed', tests.make_user('matrix-closed@test.local', false)),       -- a lead whose access has ended
  ('everywhere', tests.make_user('matrix-everywhere@test.local', false));
update public.profiles set role = 'member' where id in (select id from people where role <> 'viewer');
update public.profiles set closed_at = now() where id = (select id from people where role = 'closed');

insert into public.access_grants (profile_id, project_id, lead, work, docs, clients, money)
select p.id, pr.id::uuid, (r.levels ->> 'lead')::boolean, (r.levels ->> 'work')::public.access_level,
       (r.levels ->> 'docs')::public.access_level, (r.levels ->> 'clients')::public.access_level,
       (r.levels ->> 'money')::public.access_level
  from people p
  join roles r on r.role = case when p.role in ('viewer', 'closed') then 'lead' else p.role end
 cross join (values (:'a'), (:'a2')) pr (id);
insert into public.access_grants (profile_id, work, docs, clients, money)
select id, 'read', 'read', 'read', 'read' from people where role = 'everywhere';

-- One row per table in A, in B and (n) in no project. Ids are made from the letter, so a condition can name them.
create function pg_temp.rid(p_letter text, p_n int) returns uuid language sql immutable as
  $$ select ('dddddddd-0000-4000-8000-' || lpad(p_n::text, 6, '0') || lpad(ascii(p_letter)::text, 6, '0'))::uuid $$;

create temp table spots (letter text primary key, project uuid) on commit drop;
insert into spots values ('a', :'a'), ('b', :'b'), ('n', null);

insert into public.tasks (id, project_id, title) select pg_temp.rid(letter, 1), project, 'matrix ' || letter from spots;
insert into public.task_events (task_id, type, actor) select pg_temp.rid(letter, 1), 'comment', 'admin' from spots;
insert into public.task_attachments (id, task_id, kind, url)
  select pg_temp.rid(letter, 2), pg_temp.rid(letter, 1), 'url', 'https://example.com/x' from spots;
insert into public.tasks (id, project_id, title) select pg_temp.rid(letter, 3), project, 'question ' || letter from spots;
insert into public.approvals (id, task_id, question) select pg_temp.rid(letter, 4), pg_temp.rid(letter, 3), '?' from spots;
insert into public.calendar_events (id, uid, title, starts_at, ends_at, project_id, created_by)
  select pg_temp.rid(letter, 5), 'matrix-' || letter || '@test.local', 'event', now(), now() + interval '1 hour', project, 'owner'
    from spots;
insert into public.project_notes (id, project_id, body_md)
  select pg_temp.rid(letter, 6), project, 'note' from spots where project is not null;
insert into public.reports (id, project_id, title, body_md, author_kind)
  select pg_temp.rid(letter, 7), project, 'report', 'text', 'owner' from spots where project is not null;
insert into public.project_links (id, project_id, url)
  select pg_temp.rid(letter, 8), project, 'https://example.com/' || letter from spots where project is not null;
insert into public.project_repos (id, project_id, repo_url, repo_name, ordinal)
  select pg_temp.rid(letter, 9), project, 'https://github.com/example/' || letter, 'example/' || letter, 1 from spots where project is not null;
insert into public.organizations (id, name) select pg_temp.rid(letter, 10), 'org ' || letter from spots;
insert into public.organization_domains (domain, organization_id)
  select 'matrix-' || letter || '.example', pg_temp.rid(letter, 10) from spots;
insert into public.contacts (id, name, organization_id)
  select pg_temp.rid(letter, 11), 'contact ' || letter, pg_temp.rid(letter, 10) from spots;
insert into public.contact_emails (email, contact_id)
  select letter || '@matrix.example', pg_temp.rid(letter, 11) from spots;
insert into public.project_contacts (project_id, contact_id, role)
  select project, pg_temp.rid(letter, 11), 'client' from spots where project is not null;
insert into public.interactions (id, kind, project_id, created_by)
  select pg_temp.rid(letter, 12), 'meeting', project, 'owner' from spots;
insert into public.interaction_contacts select pg_temp.rid(letter, 12), pg_temp.rid(letter, 11) from spots;
insert into public.interaction_transcripts select pg_temp.rid(letter, 12), 'said' from spots;
insert into public.calendar_event_contacts select pg_temp.rid(letter, 5), pg_temp.rid(letter, 11) from spots;
insert into public.tags (id, name, slug) select pg_temp.rid(letter, 13), 'matrix ' || letter, 'matrix-' || letter from spots;
insert into public.project_tags select project, pg_temp.rid(letter, 13) from spots where project is not null;
insert into public.boards (id, title, slug) select pg_temp.rid(letter, 14), 'matrix ' || letter, 'matrix-' || letter from spots;
insert into public.board_projects (board_id, project_id)
  select pg_temp.rid(letter, 14), project from spots where project is not null;
insert into public.project_money (project_id, agreed_value) select project, 5000 from spots where project is not null;
insert into public.project_money_lines (id, project_id, kind, label, amount)
  select pg_temp.rid(letter, 17), project, 'income', 'line', 100 from spots where project is not null;
insert into public.project_edges (id, source_id, target_id) values
  (pg_temp.rid('a', 15), :'a', :'a2'), (pg_temp.rid('b', 15), :'a', :'b');  -- one end in B is enough to hide it
insert into public.regions (id, title, x, y, width, height) values (pg_temp.rid('n', 16), 'matrix', 0, 0, 200, 200);
update public.projects set phase = 'discovery' where id in (:'a', :'b');
-- What each person wrote, for the tables where only that may be changed.
insert into public.project_notes (project_id, body_md, author_kind, author_profile_id)
  select :'a', 'own', 'person', id from people;
insert into public.interactions (kind, project_id, created_by) select 'visit', :'a', 'person:' || id from people;
insert into public.interactions (kind, project_id, created_by, subject)
  select 'visit', :'a', 'person:' || id, 'with people' from people;
insert into public.interaction_contacts
  select id, pg_temp.rid('a', 11) from public.interactions where subject = 'with people';

-- How to find the row of a letter, and how to try each kind of write on A.
create temp table probes (tab text primary key, find text, own text, upd text, ins text) on commit drop;
insert into probes values
  ('project_money', $$project_id = {project}$$, null, $$agreed_value = 1$$,
   $$insert into public.project_money (project_id, agreed_value) values ({a2}, 1)$$),
  ('project_money_lines', $$id = {17}$$, null, $$amount = 1$$,
   $$insert into public.project_money_lines (project_id, kind, label, amount) values ({a}, 'cost', 'x', 1)$$),
  ('projects', $$id = {project}$$, null, $$summary = 'x'$$, $$insert into public.projects (slug, name) values ('matrix-new', 'x')$$),
  ('project_phase_history', $$project_id = {project}$$, null, $$note = 'x'$$,
   $$insert into public.project_phase_history (project_id, from_phase, to_phase, actor) values ({a}, 'idea', 'build', 'owner')$$),
  ('project_tags', $$project_id = {project}$$, null, $$created_at = now()$$,
   $$insert into public.project_tags (project_id, tag_id) values ({a}, {n:13})$$),
  ('tags', $$id = {13}$$, null, $$name = 'x'$$, $$insert into public.tags (name, slug) values ('new', 'matrix-new')$$),
  ('board_projects', $$project_id = {project}$$, null, $$label = 'x'$$,
   $$insert into public.board_projects (board_id, project_id) values ({n:14}, {a})$$),
  ('boards', $$id = {14}$$, null, $$title = 'x'$$, $$insert into public.boards (title, slug) values ('x', 'matrix-new')$$),
  ('project_edges', $$id = {15}$$, null, $$label = 'x'$$,
   $$insert into public.project_edges (source_id, target_id) values ({a2}, {a})$$),
  ('tasks', $$id = {1}$$, null, $$title = 'x'$$, $$insert into public.tasks (project_id, title) values ({a}, 'x')$$),
  ('task_events', $$task_id = {1}$$, null, $$actor = 'x'$$,
   $$insert into public.task_events (task_id, type, actor) values ({a:1}, 'comment', 'admin')$$),
  ('task_attachments', $$id = {2}$$, null, $$label = 'x'$$,
   $$insert into public.task_attachments (task_id, kind, storage_path) values ({a:1}, 'image', 'somebody/else.png')$$),
  ('approvals', $$id = {4}$$, null, $$decision = 'approved'$$,
   $$insert into public.approvals (task_id, question) values ({a:1}, '?')$$),
  ('calendar_events', $$id = {5}$$, null, $$title = 'x'$$,
   $$insert into public.calendar_events (uid, title, starts_at, ends_at, project_id, created_by)
     values ('matrix-new@test.local', 'x', now(), now() + interval '1 hour', {a}, 'owner')$$),
  ('project_notes', $$id = {6}$$, $$author_profile_id = auth.uid()$$, $$body_md = 'x'$$,
   $$insert into public.project_notes (project_id, body_md) values ({a}, 'x')$$),
  ('reports', $$id = {7}$$, null, $$title = 'x'$$,
   $$insert into public.reports (project_id, title, body_md, author_kind) values ({a}, 'x', 'y', 'owner')$$),
  ('project_links', $$id = {8}$$, null, $$label = 'x'$$,
   $$insert into public.project_links (project_id, url) values ({a}, 'https://example.com/new')$$),
  ('project_repos', $$id = {9}$$, null, $$repo_name = 'x'$$,
   $$insert into public.project_repos (project_id, repo_url, repo_name, ordinal) values ({a}, 'https://github.com/example/new', 'example/new', 2)$$),
  ('project_contacts', $$contact_id = {11}$$, null, $$role = 'x'$$,
   $$insert into public.project_contacts (project_id, contact_id, role) values ({a2}, {a:11}, 'x')$$),
  ('contacts', $$id = {11}$$, null, $$notes_md = 'x'$$, $$insert into public.contacts (name) values ('x') returning id$$),
  ('contact_emails', $$contact_id = {11}$$, null, $$is_primary = not is_primary$$,
   $$insert into public.contact_emails (email, contact_id) values ('new@matrix.example', {a:11})$$),
  ('organizations', $$id = {10}$$, null, $$notes_md = 'x'$$,
   $$insert into public.organizations (name) values ('x') returning id$$),
  ('organization_domains', $$organization_id = {10}$$, null, $$domain = 'new.matrix.example'$$,
   $$insert into public.organization_domains (domain, organization_id) values ('new.matrix.example', {a:10})$$),
  ('interactions', $$id = {12}$$, $$created_by = 'person:' || auth.uid() and subject is null$$, $$summary_md = 'x'$$,
   $$insert into public.interactions (kind, project_id) values ('visit', {a}) returning id$$),
  ('interaction_contacts', $$interaction_id = {12}$$,
   $$interaction_id in (select id from public.interactions where created_by = 'person:' || auth.uid())$$,
   $$contact_id = contact_id$$,
   $$insert into public.interaction_contacts (interaction_id, contact_id)
     select id, {a:11} from public.interactions where created_by = 'person:' || auth.uid() and subject is null$$),
  ('interaction_transcripts', $$interaction_id = {12}$$, null, $$body_md = 'x'$$,
   $$insert into public.interaction_transcripts (interaction_id, body_md)
     select id, 'x' from public.interactions where created_by = 'person:' || auth.uid() and subject is null$$);

create function pg_temp.fill(p_text text, p_letter text, p_a uuid, p_a2 uuid) returns text language plpgsql as $$
declare
  m text[];
begin
  p_text := replace(replace(p_text, '{a}', quote_literal(p_a)), '{a2}', quote_literal(p_a2));
  p_text := replace(p_text, '{project}', coalesce(quote_literal((select project from spots where letter = p_letter)), 'null'));
  for m in select regexp_matches(p_text, '\{([abn]):(\d+)\}', 'g') loop
    p_text := replace(p_text, '{' || m[1] || ':' || m[2] || '}', quote_literal(pg_temp.rid(m[1], m[2]::int)));
  end loop;
  for m in select regexp_matches(p_text, '\{(\d+)\}', 'g') loop
    p_text := replace(p_text, '{' || m[1] || '}', quote_literal(pg_temp.rid(p_letter, m[1]::int)));
  end loop;
  return p_text;
end $$;

-- Runs one statement as a signed-in person and always undoes it. The number of rows, or the refusal's code.
create function pg_temp.try(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  n int;
  v text;
begin
  begin
    perform set_config('request.jwt.claims', tests.claims(p_user)::text, true);
    execute 'set local session authorization authenticated';
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0099', message = n::text;
  exception
    when sqlstate 'P0099' then v := sqlerrm;
    when others then v := sqlstate || case when sqlstate = '42501' then '' else ' ' || sqlerrm end;
  end;
  execute 'reset session authorization';
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

create temp table facts (role text, tab text, spot text, what text, got text) on commit drop;
insert into facts
select p.role, t.tab, s.letter, 'read',
       pg_temp.try(p.id, 'select 1 from public.' || t.tab || ' where ' || pg_temp.fill(pr.find, s.letter, :'a', :'a2'))
  from people p cross join tabs t join probes pr using (tab) cross join spots s;
insert into facts
select p.role, t.tab, 'a', w.what,
       pg_temp.try(p.id, pg_temp.fill(case w.what
         when 'insert' then pr.ins
         when 'update' then 'update public.' || t.tab || ' set ' || pr.upd || ' where ' || coalesce(pr.own, pr.find)
         else 'delete from public.' || t.tab || ' where ' || coalesce(pr.own, pr.find) end, 'a', :'a', :'a2'))
  from people p cross join tabs t join probes pr using (tab)
 cross join (values ('insert'), ('update'), ('delete')) w (what);

-- 3. the roles, table by table -------------------------------------------------------------------------------
create function pg_temp.level(p_levels jsonb, p_part text) returns text language sql immutable as $$
  select case when p_part = 'base' then case when (p_levels ->> 'lead')::boolean then 'write' else 'read' end
              else p_levels ->> p_part end $$;

select is(f.got, case when pg_temp.level(r.levels, t.part) = 'none' then '0' else '1' end,
          format('%s reads %s of its project: %s', r.role, t.tab, pg_temp.level(r.levels, t.part)))
  from roles r cross join tabs t
  join facts f on f.role = r.role and f.tab = t.tab and f.what = 'read' and f.spot = 'a' order by t.tab, r.role;
select is((select array_agg(f.spot || ' ' || f.got) from facts f
            where f.role = r.role and f.tab = t.tab and f.what = 'read' and f.spot in ('b', 'n') and f.got <> '0'), null,
          format('%s reads %s of no other project, and none without a project', r.role, t.tab))
  from roles r cross join tabs t order by t.tab, r.role;
-- A write that failed for another reason than access is shown with its error, so it never counts as allowed.
select is((select array_agg(case when f.got = '1' then f.what else f.what || ' ' || f.got end order by f.what) from facts f
            where f.role = r.role and f.tab = t.tab and f.what <> 'read' and f.got not in ('0', '42501')),
          (select array_agg(w order by w) from jsonb_array_elements_text(t.writes) w
            where pg_temp.level(r.levels, t.part) = 'write'),
          format('%s writes %s exactly as the matrix says', r.role, t.tab))
  from roles r cross join tabs t order by t.tab, r.role;

-- 4. people without access: nothing, on any table ---------------------------------------------------------------
select is((select array_agg(f.role || ' ' || f.what || ' ' || f.spot || ' ' || f.got) from facts f
            where f.role = w.role and f.tab = t.tab and f.got not in ('0', '42501')), null,
          format('%s: nothing on %s', w.role, t.tab))
  from (values ('nobody'), ('viewer'), ('closed')) w (role) cross join tabs t order by t.tab, w.role;
select is((select array_agg(f.what || ' ' || f.spot || ' ' || f.got order by f.spot, f.what) from facts f
            where f.role = 'everywhere' and f.tab = t.tab and f.got not in ('0', '42501')),
          array['read a 1', 'read b 1'], format('read on every project: %s of A and B, nothing unfiled, no write', t.tab))
  from tabs t order by t.tab;

-- 5. the owner-only tables, the special ones, and the owner ------------------------------------------------------
select is((select array_agg(p.role || ' ' || o.name) from people p
            cross join (select jsonb_array_elements_text(doc -> 'owner_only') as name from matrix) o
            where pg_temp.try(p.id, 'select 1 from public.' || o.name) not in ('0', '42501')), null,
          'no person reads a row of an owner-only table');
select is(pg_temp.try((select id from people where role = r.role), 'select 1 from public.regions'), r.want,
          r.role || ': regions ' || r.want)
  from (values ('lead', '0'), ('everywhere', '1'), ('closed', '0')) r (role, want);
select is(pg_temp.try((select id from people where role = r.role), 'select 1 from public.calendar_event_contacts'), r.want,
          r.role || ': people of an event ' || r.want)
  from (values ('lead', '1'), ('team', '0'), ('clients', '0'), ('everywhere', '2')) r (role, want);
select is(pg_temp.try((select id from people where role = r.role), 'select 1 from public.profiles'), r.want,
          r.role || ': profiles ' || r.want)
  from (values ('lead', '1'), ('nobody', '1'), ('viewer', '0'), ('closed', '0')) r (role, want);
select is(pg_temp.try((select id from people where role = 'lead'), $$update public.profiles set role = 'admin'$$), '0',
          'nobody promotes themselves');
select is(pg_temp.try((select id from people where role = 'lead'),
                      $$insert into public.access_grants (profile_id, money) values (auth.uid(), 'write')$$), '42501',
          'nobody gives themselves access');
select is(pg_temp.try(:'owner_id', 'select 1 from public.tasks where title like ''matrix %'''), '3',
          'the owner reads the tasks of A, of B and of no project');
select is(pg_temp.try(:'owner_id', 'delete from public.tasks where title like ''matrix %'''), '3',
          'and may still delete them');

select * from finish();
rollback;
