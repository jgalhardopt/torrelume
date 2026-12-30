-- ADR-0032 — what the security review found in the database.
--
--   row estimates            PostgREST answers `Prefer: count=planned` with the planner's own estimate, which is made from
--                            samples of every row, whoever asks. With comparisons (`label=lt.M`) such estimates give back
--                            pieces of hidden texts, dates and counts. No samples are kept any more, of any column.
--   member_task_guard()      161's, with three changes: a task cannot come to hang under itself; whoever may not write in
--                            the project is told nothing about who else can; everything else is unchanged.
--   member_task_bin()        a task and all below it go to the bin together or not at all, also when somebody writes to the
--                            table directly, and the record of it is the database's.
--   person_task_event(…)     165's, without the two events that the trigger above now writes.
--   access_audit             a changed address of an account is on record (that it changed, not the address).
--   agent_money_recent(…)    lets the MCP server refuse a write that repeats an amount, as the Agent API does.
--   the bucket task-media    takes no file that a browser would run: the type is checked by the store, at the upload.
--
-- Idempotent.

-- 1. no samples ---------------------------------------------------------------------------------------------------
-- Postgres then assumes the same share of rows whatever a column is compared with. Measured with 20,000 tasks and 100,000
-- events: no query of the app takes more than 1.5 ms longer (ADR-0032 D15). How many rows a table has in all remains
-- visible to somebody signed in who asks for it; the gateways this project ships refuse that question (docker/Caddyfile).
-- `audit_log` belongs to supabase_admin where the hardening script has run, which does the same for it and drops the samples
-- that are already there. A hosted project gives nobody the rights for that, so there the samples from before go by giving each
-- column the type it has: Postgres then forgets them, and rewrites nothing. It refuses that for a column that a view, a rule or
-- a trigger names; the notice says how many are left. A new column needs `set statistics 0` too: 166's test says so.
do $$
declare
  c record;
begin
  if to_regnamespace('torrelume_guard') is null then
    for c in
      select s.tablename, s.attname, pg_catalog.format_type(a.atttypid, a.atttypmod) as kind
        from pg_catalog.pg_stats s
        join pg_catalog.pg_class t on t.relnamespace = 'public'::regnamespace and t.relname = s.tablename and t.relkind in ('r', 'p')
        join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attname = s.attname and a.attgenerated = ''
       where s.schemaname = 'public' and t.relowner = (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user)
    loop
      begin
        execute format('alter table public.%I alter column %I type %s', c.tablename, c.attname, c.kind);
      exception when feature_not_supported or dependent_objects_still_exist or invalid_table_definition then
        null;  -- something names it: the notice below counts it
      end;
    end loop;
  end if;
  for c in
    select t.relname, a.attname
      from pg_catalog.pg_class t
      join pg_catalog.pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
     where t.relnamespace = 'public'::regnamespace and t.relkind in ('r', 'p')
       and t.relowner = (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user)
       and coalesce(a.attstattarget, -1) <> 0
  loop
    execute format('alter table public.%I alter column %I set statistics 0', c.relname, c.attname);
  end loop;
  -- The same for what an index works out from a column (`lower(title)`): Postgres samples that as well. A new index over
  -- an expression needs it too; 166's test says so.
  for c in
    select i.relname, a.attnum
      from pg_catalog.pg_index x
      join pg_catalog.pg_class i on i.oid = x.indexrelid
      join pg_catalog.pg_class t on t.oid = x.indrelid
      join pg_catalog.pg_attribute a on a.attrelid = i.oid and a.attnum > 0
     where t.relnamespace = 'public'::regnamespace and t.relkind in ('r', 'p')
       and t.relowner = (select r.oid from pg_catalog.pg_roles r where r.rolname = current_user)
       and x.indkey[a.attnum - 1] = 0
       and coalesce(a.attstattarget, -1) <> 0
  loop
    execute format('alter index public.%I alter column %s set statistics 0', c.relname, c.attnum);
  end loop;
  select count(*) as n into c
    from pg_catalog.pg_stats s
    join pg_catalog.pg_attribute a on a.attrelid = format('public.%I', s.tablename)::regclass and a.attname = s.attname
   where s.schemaname = 'public' and a.attstattarget = 0;
  if c.n > 0 then
    raise notice '166: % columns still have samples from before; where supabase_admin can be used, the hardening script drops them', c.n;
  end if;
end $$;

-- 2. tasks ----------------------------------------------------------------------------------------------------
create or replace function public.member_task_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reworded boolean := tg_op = 'INSERT'
    or (new.title, new.description_md, new.assignee_type, new.assignee_id)
       is distinct from (old.title, old.description_md, old.assignee_type, old.assignee_id);
begin
  if auth.uid() is null then
    return new;
  end if;
  if public.is_admin() then
    -- Correcting a title or assigning the task is not agreeing to the text under it. The owner may also empty the
    -- column by hand: that is how the app accepts a text as it stands.
    if tg_op = 'UPDATE' and new.description_md is distinct from old.description_md then
      new.edited_by := null;
    end if;
    return new;
  end if;
  if v_reworded then
    new.edited_by := auth.uid();
  end if;
  -- 166: the row rule refuses this one. An answer from here would say who can open the project and who cannot.
  if new.project_id is null or new.project_id not in (select public.my_projects('work', 'write')) then
    return new;
  end if;

  if tg_op = 'UPDATE' and public.agent_holds_task(old.id) then
    raise exception 'agent_holds_task: an agent is working on it or waiting for an answer (ADR-0032 D7)' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' or (new.assignee_type, new.assignee_id) is distinct from (old.assignee_type, old.assignee_id) then
    if not (case new.assignee_type
              when 'unassigned' then new.assignee_id is null
              when 'admin' then new.assignee_id is null
              -- Somebody who signs in must be able to open the task. A name without an account is only a label.
              when 'human' then exists (
                select 1 from public.agents a
                 where a.id = new.assignee_id and a.kind = 'human' and a.active
                   and (a.profile_id is null or public.person_can(a.profile_id, new.project_id, 'work', 'read')))
              else false  -- handing work to an agent, or to a guest, is the owner's
            end) then
      raise exception 'assignee_not_allowed (ADR-0032 D7)' using errcode = '42501';
    end if;
  elsif new.assignee_type = 'ai' then
    -- Also a finished one: the agent that closed it may reopen it, and would find another person's text there.
    raise exception 'assignee_not_allowed: give the task to a person first (ADR-0032 D7)' using errcode = '42501';
  end if;

  if new.parent_task_id is not null
     and (tg_op = 'INSERT' or new.parent_task_id is distinct from old.parent_task_id)
     and (not exists (select 1 from public.tasks p
                       where p.id = new.parent_task_id and p.project_id = new.project_id
                         and p.deleted_at is null and not public.agent_holds_task(p.id))
          -- 166: under itself, or under a task that hangs below it, it would vanish from every list.
          or new.id in (with recursive above as (
                          select new.parent_task_id as id
                          union
                          select p.parent_task_id from public.tasks p join above a on p.id = a.id
                           where p.parent_task_id is not null)
                        select a.id from above a)) then
    raise exception 'parent_not_allowed (ADR-0032 D7)' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.member_task_guard() from public, anon, authenticated, service_role;

create or replace function public.member_task_bin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_member() then
    return null;
  end if;
  -- Refusing an agent's task is the row guard's; what it cannot see is a subtask that was left out.
  if exists (select 1 from now_rows n join before_rows b on b.id = n.id
               join public.tasks c on c.parent_task_id = n.id
              where n.deleted_at is not null and b.deleted_at is null and c.deleted_at is null) then
    raise exception 'branch_not_whole: a task goes to the bin with all its subtasks (ADR-0032 D7)' using errcode = '42501';
  end if;
  insert into public.task_events (task_id, type, actor, payload)
  with recursive changed as (
    select n.id, n.parent_task_id, n.deleted_at is not null as binned
      from now_rows n join before_rows b on b.id = n.id
     where (n.deleted_at is null) <> (b.deleted_at is null)
  ), below as (
    select c.id as root, c.id, c.binned from changed c
     where not exists (select 1 from changed p where p.id = c.parent_task_id)
    union
    select b.root, c.id, c.binned from below b join changed c on c.parent_task_id = b.id
  )
  select b.root, case when bool_and(b.binned) then 'deleted' else 'restored' end, 'person:' || auth.uid()::text,
         jsonb_build_object('via', 'ui') || case when bool_and(b.binned) then
           jsonb_build_object('children', coalesce(jsonb_agg(b.id order by b.id) filter (where b.id <> b.root), '[]'::jsonb))
           else '{}'::jsonb end
    from below b group by b.root;
  return null;
end;
$$;
comment on function public.member_task_bin() is
  'ADR-0032 D7, D11 — when a person who is not the owner bins or restores tasks: whole branches only, and one event per branch, with the ids an undo brings back.';
revoke all on function public.member_task_bin() from public, anon, authenticated, service_role;
drop trigger if exists member_task_bin on public.tasks;
create trigger member_task_bin after update on public.tasks
  referencing old table as before_rows new table as now_rows
  for each statement execute function public.member_task_bin();

create or replace function public.person_task_event(p_task_id uuid, p_type text, p_payload jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb;
begin
  if not public.is_member() or p_task_id is null
     or p_task_id not in (select public.my_tasks('write')) then
    raise exception 'task not found' using errcode = '42501';
  end if;
  -- A comment on such a task would be read as an instruction by a worker whose key may reach other projects.
  if public.agent_holds_task(p_task_id) then
    raise exception 'agent_holds_task: an agent is working on it or waiting for an answer (ADR-0032 D7)' using errcode = '42501';
  end if;

  v_payload := case p_type
    when 'comment' then jsonb_build_object('note_md', btrim(p_payload ->> 'note_md'))
    when 'created' then '{}'::jsonb
    -- Names of columns, nothing else.
    when 'update' then jsonb_build_object('fields', (
      select coalesce(jsonb_agg(f.name order by f.name), '[]'::jsonb)
        from (select distinct e.value #>> '{}' as name
                from jsonb_array_elements(case when jsonb_typeof(p_payload -> 'fields') = 'array'
                                               then p_payload -> 'fields' else '[]'::jsonb end) e) f
       where f.name in ('title', 'description_md', 'status', 'priority', 'deadline_at', 'assignee_id',
                        'assignee_type', 'parent_task_id', 'sort_order')))
  end;
  if v_payload is null then
    raise exception 'event type not allowed: %', left(coalesce(p_type, '?'), 40) using errcode = '22023';
  end if;
  if p_type = 'comment' and coalesce(char_length(v_payload ->> 'note_md'), 0) not between 1 and 10000 then
    raise exception 'a comment has 1 to 10000 characters' using errcode = '22023';
  end if;

  insert into public.task_events (task_id, type, actor, payload)
  values (p_task_id, p_type, 'person:' || auth.uid()::text, v_payload || jsonb_build_object('via', 'ui'));
end;
$$;
revoke all on function public.person_task_event(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.person_task_event(uuid, text, jsonb) to authenticated;

-- 3. an account's address ---------------------------------------------------------------------------------------
-- Where the auth server's own address is open, a person can move their account to another mailbox. access_audit() leaves
-- names and addresses out, so it needs a word for that.
create or replace function public.profile_email_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
          'access.update', 'profiles:' || new.id, 'allowed', '{"changed": ["email"]}'::jsonb);
  return null;
end;
$$;
revoke all on function public.profile_email_audit() from public, anon, authenticated, service_role;
drop trigger if exists profile_email_audit on public.profiles;
create trigger profile_email_audit after update of email on public.profiles
  for each row when (old.email is distinct from new.email) execute function public.profile_email_audit();

-- 4. amounts, over MCP ----------------------------------------------------------------------------------------------
-- atlas_money_recent() of 163 starts from a key; an MCP session knows its agent. The same amounts.
create or replace function public.agent_money_recent(p_agent_id uuid)
returns numeric[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct s.amount), '{}') from public.atlas_money_shown s
   where s.agent_id = p_agent_id and s.shown_at > now() - interval '24 hours';
$$;
comment on function public.agent_money_recent(uuid) is
  'ADR-0032 D5a — the amounts an agent was given in the last day; what it writes over MCP may not repeat them.';
revoke all on function public.agent_money_recent(uuid) from public, anon, authenticated, service_role;
grant execute on function public.agent_money_recent(uuid) to service_role;

-- 5. files that a browser would run -----------------------------------------------------------------------------
-- A signed link says "save this" in a part that anybody can cut off, and an upload link takes whatever type the
-- uploader names. So the store itself refuses SVG, HTML and XML; the app sends such a text as text/plain (storedMime() in
-- src/lib/attachments/mime.ts has the same list). Files that are there already stay.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    update storage.buckets
       set allowed_mime_types = array['image/webp', 'image/jpeg', 'image/jpg', 'image/png', 'image/avif', 'image/gif',
                                      'application/pdf', 'text/plain', 'text/markdown', 'text/csv',
                                      'application/octet-stream']
     where id = 'task-media';
  end if;
end $$;
