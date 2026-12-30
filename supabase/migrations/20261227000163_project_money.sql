-- ADR-0032 D5, D5a — a project's money, apart from everything else.
--
--   project_money         one row per project: currency, agreed value, a note
--   project_money_lines   income and cost, each planned, invoiced or paid, with dates and a link to the document
--   is_money              on notes and reports: filed under Money, so they follow that right and not Documents
--
-- Who reads it: the owner, and whoever has the Money part (`my_projects('money', …)`, 160). No mandate capability
-- covers it: `agent_project_get` leaves out reports filed under Money (restated here), the share links and the
-- Agent API leave out such notes (in the app), and neither table is in the Realtime publication or writes to
-- `task_events`. `audit_log` records who changed what, without the amounts.
--
-- Atlas is the one exception (D5a). `atlas_money_read()` answers for a **person**: what that person may see, and
-- nothing without one. It needs `money:read`, a scope that only Atlas's global key may hold and that the owner turns
-- on and off with `atlas_money_access()`. It remembers for a day which amounts it gave, so that the app can refuse them in
-- what Atlas then writes where people without Money read.
--
-- It is a record, not invoicing software. Idempotent.

-- 1. tables --------------------------------------------------------------------------------------------------
create table if not exists public.project_money (
  project_id   uuid primary key references public.projects(id) on delete cascade,
  currency     text not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  agreed_value numeric(14, 2) check (agreed_value >= 0),
  note_md      text not null default '' check (char_length(note_md) <= 8000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
comment on table public.project_money is
  'ADR-0032 D5 — what a project is worth. One row per project; no row means nothing was written down. The lines use its currency.';

create table if not exists public.project_money_lines (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  kind         text not null check (kind in ('income', 'cost')),
  status       text not null default 'planned' check (status in ('planned', 'invoiced', 'paid')),
  label        text not null check (char_length(btrim(label)) between 1 and 200),
  amount       numeric(14, 2) not null check (amount <> 0),  -- below zero: a credit note or a refund
  issued_on    date,
  due_on       date,
  paid_on      date,
  document_url text check (document_url is null or (document_url ~ '^https://[^\s<>"]+$' and char_length(document_url) <= 2048)),
  created_by   text not null default 'owner' check (created_by ~ '^[a-z0-9][a-z0-9_:-]{0,63}$'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint project_money_lines_paid_on check (paid_on is null or status = 'paid')
);
create index if not exists project_money_lines_project_idx on public.project_money_lines (project_id, created_at);
comment on table public.project_money_lines is
  'ADR-0032 D5 — income and cost of a project. For a cost, invoiced means that the bill arrived.';

alter table public.project_notes add column if not exists is_money boolean not null default false;
alter table public.reports add column if not exists is_money boolean not null default false;
comment on column public.project_notes.is_money is 'Filed under Money: read with the Money right, not with Documents. Never given to a guest or an agent.';
comment on column public.reports.is_money is 'Filed under Money, for every version of the report (trigger reports_money_series).';

-- 2. rights ---------------------------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['project_money', 'project_money_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    -- No service_role: server code reads money in the session of whoever asks, or through atlas_money_read().
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format('create policy admin_all on public.%I for all to authenticated '
                   'using ((select public.is_admin())) with check ((select public.is_admin()))', t);
    execute format('drop policy if exists member_read on public.%I', t);
    execute format('create policy member_read on public.%I for select to authenticated '
                   'using (project_id in (select public.my_projects(''money'', ''read'')))', t);
    execute format('drop policy if exists member_insert on public.%I', t);
    execute format('create policy member_insert on public.%I for insert to authenticated '
                   'with check (project_id in (select public.my_projects(''money'', ''write'')))', t);
    execute format('drop policy if exists member_update on public.%I', t);
    execute format('create policy member_update on public.%I for update to authenticated '
                   'using (project_id in (select public.my_projects(''money'', ''write''))) '
                   'with check (project_id in (select public.my_projects(''money'', ''write'')))', t);
    execute format('drop policy if exists member_delete on public.%I', t);
    execute format('create policy member_delete on public.%I for delete to authenticated '
                   'using (project_id in (select public.my_projects(''money'', ''write'')))', t);
    execute format('drop trigger if exists %I on public.%I', t || '_set_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row '
                   'execute function extensions.moddatetime(updated_at)', t || '_set_updated_at', t);
  end loop;
end $$;

drop trigger if exists a_member_write on public.project_money;
create trigger a_member_write before insert or update on public.project_money
  for each row execute function public.member_write_guard(
    'project_id,currency,agreed_value,note_md', 'currency,agreed_value,note_md', '{}');
drop trigger if exists a_member_write on public.project_money_lines;
create trigger a_member_write before insert or update on public.project_money_lines
  for each row execute function public.member_write_guard(
    'project_id,kind,status,label,amount,issued_on,due_on,paid_on,document_url',
    'kind,status,label,amount,issued_on,due_on,paid_on,document_url',
    '{"created_by":"$person"}');

-- Notes and reports: two doors, one per right. A note moves between them when its writer has both.
drop trigger if exists a_member_write on public.project_notes;
create trigger a_member_write before insert or update on public.project_notes
  for each row execute function public.member_write_guard(
    'project_id,body_md,category,tags,source,is_money', 'body_md,category,tags,is_money',
    '{"author_kind":"person","author_label":"$name","author_profile_id":"$uid","share_link_id":null,"author_token_hash":null}');

drop policy if exists member_read on public.project_notes;
create policy member_read on public.project_notes for select to authenticated
  using ((not is_money and project_id in (select public.my_projects('docs', 'read')))
         or (is_money and project_id in (select public.my_projects('money', 'read'))));
drop policy if exists member_insert on public.project_notes;
create policy member_insert on public.project_notes for insert to authenticated
  with check ((not is_money and project_id in (select public.my_projects('docs', 'write')))
              or (is_money and project_id in (select public.my_projects('money', 'write'))));
drop policy if exists member_update on public.project_notes;
create policy member_update on public.project_notes for update to authenticated
  using (author_profile_id = (select auth.uid())
         and ((not is_money and project_id in (select public.my_projects('docs', 'write')))
              or (is_money and project_id in (select public.my_projects('money', 'write')))))
  with check (author_profile_id = (select auth.uid())
              and ((not is_money and project_id in (select public.my_projects('docs', 'write')))
                   or (is_money and project_id in (select public.my_projects('money', 'write')))));
drop policy if exists member_delete on public.project_notes;
create policy member_delete on public.project_notes for delete to authenticated
  using (author_profile_id = (select auth.uid())
         and ((not is_money and project_id in (select public.my_projects('docs', 'write')))
              or (is_money and project_id in (select public.my_projects('money', 'write')))));

drop policy if exists member_read on public.reports;
create policy member_read on public.reports for select to authenticated
  using ((not is_money and project_id in (select public.my_projects('docs', 'read')))
         or (is_money and project_id in (select public.my_projects('money', 'read'))));

-- A report is filed with all its versions: an older one would otherwise still show the amounts.
create or replace function public.reports_money_series()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.is_money := new.is_money or exists (
      select 1 from public.reports r where r.series_id = new.series_id and r.is_money);
    return new;
  end if;
  update public.reports r set is_money = new.is_money
   where r.series_id = new.series_id and r.is_money is distinct from new.is_money;
  return null;
end;
$$;
drop trigger if exists reports_money_series_new on public.reports;
create trigger reports_money_series_new before insert on public.reports
  for each row execute function public.reports_money_series();
drop trigger if exists reports_money_series on public.reports;
create trigger reports_money_series after update of is_money on public.reports
  for each row when (old.is_money is distinct from new.is_money) execute function public.reports_money_series();

-- 3. who changed it, without the amounts -------------------------------------------------------------------------
create or replace function public.money_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
begin
  insert into public.audit_log (actor_kind, action, resource, project_id, outcome, metadata)
  values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
          'money.' || lower(tg_op), tg_table_name || ':' || coalesce(v_row ->> 'id', v_row ->> 'project_id'),
          (v_row ->> 'project_id')::uuid, 'allowed',
          jsonb_strip_nulls(jsonb_build_object(
            'person', case when public.is_member() then auth.uid() end,
            'fields', case when tg_op = 'UPDATE' then (
              select jsonb_agg(n.key order by n.key) from jsonb_each(v_new) n
               where n.value is distinct from v_old -> n.key and n.key <> 'updated_at') end)));
  return null;
end;
$$;
drop trigger if exists money_audit on public.project_money;
create trigger money_audit after insert or update or delete on public.project_money
  for each row execute function public.money_audit();
drop trigger if exists money_audit on public.project_money_lines;
create trigger money_audit after insert or update or delete on public.project_money_lines
  for each row execute function public.money_audit();

-- 4. Atlas, for the person who asks --------------------------------------------------------------------------------
create table if not exists public.atlas_money_shown (
  id         bigint generated always as identity primary key,
  -- By agent: a new key does not make Atlas forget.
  agent_id   uuid not null references public.agents(id) on delete cascade,
  person_id  uuid not null references public.profiles(id) on delete cascade,
  amount     numeric(14, 2) not null,
  shown_at   timestamptz not null default now()
);
create index if not exists atlas_money_shown_idx on public.atlas_money_shown (agent_id, shown_at desc);
alter table public.atlas_money_shown enable row level security;
revoke all on public.atlas_money_shown from public, anon, authenticated, service_role;
comment on table public.atlas_money_shown is
  'ADR-0032 D5a — the amounts Atlas was given in the last day, so the app can refuse them in what it writes elsewhere. Read only through atlas_money_recent().';

-- The scope: only Atlas's global key, as for contacts (112).
create or replace function public.api_keys_money_scope_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if 'money:read' = any (new.scopes) and (new.mandate_id is not null or not exists (
       select 1 from public.agents a where a.id = new.agent_id and a.slug = 'atlas')) then
    raise exception 'api_keys: only Atlas''s global key may hold money:read (ADR-0032 D5a)' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists api_keys_money_scope_guard on public.api_keys;
create trigger api_keys_money_scope_guard
  before insert or update of scopes, agent_id, mandate_id on public.api_keys
  for each row execute function public.api_keys_money_scope_guard();

create or replace function public.api_keys_money_scope_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old boolean := tg_op = 'UPDATE' and 'money:read' = any (old.scopes);
  v_new boolean := 'money:read' = any (new.scopes);
begin
  if v_old <> v_new then
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
            'api_key.money_scope', 'api_key:' || new.id, 'allowed',
            jsonb_build_object('key_prefix', new.key_prefix, 'allowed', v_new));
  end if;
  return null;
end;
$$;
drop trigger if exists api_keys_money_scope_audit on public.api_keys;
create trigger api_keys_money_scope_audit
  after insert or update of scopes on public.api_keys
  for each row execute function public.api_keys_money_scope_audit();

-- The owner's switch. Off until used. Returns how many keys it changed (0: Atlas has no live key).
create or replace function public.atlas_money_access(p_allowed boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'only the owner decides this' using errcode = '42501';
  end if;
  update public.api_keys k
     set scopes = case when p_allowed then k.scopes || array['money:read'] else array_remove(k.scopes, 'money:read') end
    from public.agents a
   where a.id = k.agent_id and a.slug = 'atlas' and k.mandate_id is null and k.revoked_at is null
     and ('money:read' = any (k.scopes)) is distinct from p_allowed;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- What `p_person` may see of the money of one project, or of all. Refuses without a person: the key is never the
-- answer to "who may see this". Each read is on record, and so is a refusal.
create or replace function public.atlas_money_read(p_key_id uuid, p_person uuid, p_project uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_lines    constant integer := 100;
  v_reason   text;
  v_ids      uuid[];
  v_projects jsonb;
  v_atlas    uuid;
begin
  select a.id into v_atlas from public.api_keys k join public.agents a on a.id = k.agent_id and a.slug = 'atlas'
   where k.id = p_key_id and k.mandate_id is null and k.revoked_at is null and k.suspended_at is null
     and 'money:read' = any (k.scopes);
  if v_atlas is null then
    v_reason := 'money_not_allowed';
  elsif p_person is null then
    v_reason := 'no_person';
  else
    select array_agg(p.id) into v_ids from public.projects p
     where (p_project is null or p.id = p_project)
       and public.person_can(p_person, p.id, 'money', 'read');
    if v_ids is null then
      v_reason := 'nothing_to_see';  -- no such project, or not for this person: the same answer
    end if;
  end if;

  if v_reason is null then
    select jsonb_agg(jsonb_build_object(
             -- An archived project may still be owed money: it counts, and says that it is archived.
             'project', jsonb_build_object('id', p.id, 'slug', p.slug, 'name', p.name,
                                           'archived', p.archived_at is not null or p.status = 'archived'),
             'currency', coalesce(m.currency, 'EUR'),
             'agreed_value', m.agreed_value,
             'income', s.income, 'cost', s.cost,
             'note_md', case when p_project is not null then m.note_md end,
             'lines', case when p_project is not null then s.lines end,
             'lines_total', s.n) order by p.name, p.id)
      into v_projects
      from public.projects p
      left join public.project_money m on m.project_id = p.id
      cross join lateral (
        select count(*) as n,
               jsonb_build_object(
                 'planned',  coalesce(sum(l.amount) filter (where l.kind = 'income' and l.status = 'planned'), 0),
                 'invoiced', coalesce(sum(l.amount) filter (where l.kind = 'income' and l.status = 'invoiced'), 0),
                 'paid',     coalesce(sum(l.amount) filter (where l.kind = 'income' and l.status = 'paid'), 0)) as income,
               jsonb_build_object(
                 'planned',  coalesce(sum(l.amount) filter (where l.kind = 'cost' and l.status = 'planned'), 0),
                 'invoiced', coalesce(sum(l.amount) filter (where l.kind = 'cost' and l.status = 'invoiced'), 0),
                 'paid',     coalesce(sum(l.amount) filter (where l.kind = 'cost' and l.status = 'paid'), 0)) as cost,
               coalesce((select jsonb_agg(to_jsonb(x) - 'rn' order by x.rn) from (
                 select l2.id, l2.kind, l2.status, l2.label, l2.amount, l2.issued_on, l2.due_on, l2.paid_on,
                        row_number() over (order by l2.created_at desc, l2.id) as rn
                   from public.project_money_lines l2 where l2.project_id = p.id
                  order by rn limit c_lines) x), '[]'::jsonb) as lines
          from public.project_money_lines l where l.project_id = p.id) s
     where p.id = any (v_ids) and (m.project_id is not null or s.n > 0 or p_project is not null);

    -- Every amount in the answer that is not zero.
    delete from public.atlas_money_shown where shown_at < now() - interval '24 hours';
    insert into public.atlas_money_shown (agent_id, person_id, amount)
    select distinct v_atlas, p_person, abs((v #>> '{}')::numeric)
      from (select jsonb_path_query(v_projects, '$[*].agreed_value') as v
            union all select jsonb_path_query(v_projects, '$[*].income.*')
            union all select jsonb_path_query(v_projects, '$[*].cost.*')
            union all select jsonb_path_query(v_projects, '$[*].lines[*].amount')) a
     where jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric <> 0;
  end if;

  insert into public.audit_log (actor_kind, actor_key_prefix, actor_agent_id, action, resource, project_id, outcome, reason, metadata)
  select 'agent', k.key_prefix, k.agent_id, 'money.read', coalesce('project:' || p_project, 'projects'), p_project,
         case when v_reason is null then 'allowed' else 'refused' end::public.audit_outcome, v_reason,
         jsonb_strip_nulls(jsonb_build_object('person', p_person, 'projects', cardinality(v_ids)))
    from (select 1) one left join public.api_keys k on k.id = p_key_id;

  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  return jsonb_build_object('ok', true, 'projects', coalesce(v_projects, '[]'::jsonb), 'lines_limit', c_lines);
end;
$$;
comment on function public.atlas_money_read(uuid, uuid, uuid) is
  'ADR-0032 D5a — the money that p_person may see, for Atlas''s key with money:read. {ok, projects} or {ok:false, reason: money_not_allowed | no_person | nothing_to_see}. Audited; the amounts are kept a day for atlas_money_recent().';

-- Amounts that the app found in the words of an answer (a note, a label): in no column, but given all the same.
create or replace function public.atlas_money_remember(p_key_id uuid, p_person uuid, p_amounts numeric[])
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.atlas_money_shown (agent_id, person_id, amount)
  select distinct k.agent_id, p_person, round(abs(a.amount), 2)
    from public.api_keys k cross join unnest(p_amounts) a (amount)
   where k.id = p_key_id and k.agent_id is not null and round(abs(a.amount), 2) between 0.01 and 999999999999;
$$;

-- The amounts that this key's agent was given in the last day.
create or replace function public.atlas_money_recent(p_key_id uuid)
returns numeric[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct s.amount), '{}') from public.atlas_money_shown s
   where s.agent_id = (select k.agent_id from public.api_keys k where k.id = p_key_id) and s.shown_at > now() - interval '24 hours';
$$;

revoke all on function public.reports_money_series() from public, anon, authenticated, service_role;
revoke all on function public.money_audit() from public, anon, authenticated, service_role;
revoke all on function public.api_keys_money_scope_guard() from public, anon, authenticated, service_role;
revoke all on function public.api_keys_money_scope_audit() from public, anon, authenticated, service_role;
revoke all on function public.atlas_money_access(boolean) from public, anon, authenticated, service_role;
revoke all on function public.atlas_money_read(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.atlas_money_remember(uuid, uuid, numeric[]) from public, anon, authenticated, service_role;
revoke all on function public.atlas_money_recent(uuid) from public, anon, authenticated, service_role;
grant execute on function public.atlas_money_access(boolean) to authenticated;
grant execute on function public.atlas_money_read(uuid, uuid, uuid) to service_role;
grant execute on function public.atlas_money_remember(uuid, uuid, numeric[]) to service_role;
grant execute on function public.atlas_money_recent(uuid) to service_role;

-- 5. the MCP project read leaves out reports filed under Money (045, restated with one condition) ---------------------
create or replace function public.agent_project_get(
  p_key_hash   text,
  p_project_id uuid default null,
  p_request_id text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_body_max    constant integer := 20000;
  c_top_max     constant integer := 25;
  c_reports_max constant integer := 20;
  v_auth     jsonb;
  v_ids      uuid[];
  p          public.projects%rowtype;
  v_projects jsonb;
  v_counts   jsonb;
  v_top      jsonb;
  v_reports  jsonb;
begin
  -- list mode -------------------------------------------------------------------------------------
  if p_project_id is null then
    v_auth := public.agent_grant_check(p_key_hash, 'project.read');
    if not coalesce((v_auth ->> 'ok')::boolean, false) then
      perform public.agent_audit(v_auth, 'project.list', 'refused', v_auth ->> 'reason', null, null,
                                 p_request_id);
      return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason');
    end if;

    select m.project_ids into v_ids from public.mandates m where m.id = (v_auth ->> 'mandate_id')::uuid;

    select coalesce(jsonb_agg(jsonb_build_object(
             'id', pr.id, 'slug', pr.slug, 'name', pr.name, 'summary', pr.summary,
             'status', pr.status, 'phase', pr.phase, 'phase_note', pr.phase_note,
             'open_tasks', (select count(*) from public.tasks t
                             where t.project_id = pr.id and t.deleted_at is null
                               and t.archived_at is null and t.status not in ('done', 'cancelled')),
             'hitl', (select count(*) from public.tasks t
                       where t.project_id = pr.id and t.deleted_at is null and t.archived_at is null
                         and t.is_ai_blocker and t.status not in ('done', 'cancelled')))
             order by pr.name, pr.id), '[]'::jsonb)
      into v_projects
      from public.projects pr
     where pr.id = any (v_ids);

    perform public.agent_audit(v_auth, 'project.list', 'allowed', null, null,
                               'mandate:' || (v_auth ->> 'mandate_id'), p_request_id,
                               jsonb_build_object('count', jsonb_array_length(v_projects)));
    return jsonb_build_object('ok', true, 'projects', v_projects);
  end if;

  -- one project -----------------------------------------------------------------------------------
  v_auth := public.mandate_authorize(p_key_hash, 'project.read', p_project_id);
  if not coalesce((v_auth ->> 'ok')::boolean, false) then
    perform public.agent_audit(v_auth, 'project.get', 'refused', v_auth ->> 'reason', p_project_id,
                               'project:' || p_project_id, p_request_id);
    return jsonb_build_object('ok', false, 'reason', v_auth ->> 'reason');
  end if;

  select * into p from public.projects where id = p_project_id;

  select jsonb_build_object(
           'total', count(*),
           'by_status', jsonb_build_object(
             'todo', count(*) filter (where t.status = 'todo'),
             'in_progress', count(*) filter (where t.status = 'in_progress'),
             'blocked', count(*) filter (where t.status = 'blocked'),
             'review', count(*) filter (where t.status = 'review'),
             'inbox', count(*) filter (where t.status = 'inbox')),
           'hitl', count(*) filter (where t.is_ai_blocker),
           'urgent', count(*) filter (where t.priority = 'urgent'),
           'overdue', count(*) filter (where t.deadline_at < now()))
    into v_counts
    from public.tasks t
   where t.project_id = p.id and t.deleted_at is null and t.archived_at is null
     and t.status not in ('done', 'cancelled');

  -- `t` (the table alias) is typed public.tasks; a subquery alias would be an anonymous record.
  select coalesce(jsonb_agg(public.agent_task_json(to_jsonb(x.task)) order by x.rn), '[]'::jsonb)
    into v_top
    from (select t as task,
                 row_number() over (order by t.is_ai_blocker desc, t.priority, t.deadline_at nulls last,
                                             t.updated_at desc, t.id) as rn
            from public.tasks t
           where t.project_id = p.id and t.deleted_at is null and t.archived_at is null
             and t.status not in ('done', 'cancelled')
           order by rn
           limit c_top_max) x;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'series_id', r.series_id, 'version', r.version, 'title', r.title,
           'task_id', r.task_id, 'author_kind', r.author_kind, 'chars', char_length(r.body_md),
           'created_at', r.created_at) order by r.created_at desc, r.id), '[]'::jsonb)
    into v_reports
    from (select * from public.reports rp
           where rp.project_id = p.id and rp.superseded_by is null and not rp.is_money  -- 163
           order by rp.created_at desc, rp.id
           limit c_reports_max) r;

  perform public.agent_audit(v_auth, 'project.get', 'allowed', null, p.id, 'project:' || p.id,
                             p_request_id);

  return jsonb_build_object(
    'ok', true,
    'project', jsonb_build_object(
      'id', p.id, 'slug', p.slug, 'name', p.name, 'summary', p.summary, 'status', p.status,
      'phase', p.phase, 'phase_note', p.phase_note, 'phase_updated_at', p.phase_updated_at,
      'phase_updated_by', p.phase_updated_by,
      'context_md', left(p.context_md, c_body_max), 'goals_md', left(p.goals_md, c_body_max),
      'updated_at', p.updated_at),
    'truncated', to_jsonb(array_remove(array[
      case when char_length(p.context_md) > c_body_max then 'context_md' end,
      case when char_length(p.goals_md) > c_body_max then 'goals_md' end], null)),
    'open_tasks', v_counts,
    'top_tasks', v_top,
    'top_tasks_limit', c_top_max,
    'reports', v_reports,
    'reports_limit', c_reports_max
  );
end;
$$;
revoke all on function public.agent_project_get(text, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.agent_project_get(text, uuid, text) to service_role;
