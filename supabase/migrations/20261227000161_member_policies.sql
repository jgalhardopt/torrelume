-- ADR-0032 — what people other than the owner may read and write, table by table.
--
-- Each policy here stands beside the owner's `admin_*` policy; Postgres lets a row through when any policy does.
-- A table that is not in this file is the owner's only. supabase/tests/160-access-matrix.test.sql fails when a
-- table is in neither list.
--
-- A policy decides about rows. What may be written *in* a row is decided by the trigger `a_member_write`: for
-- each table the columns a person may set, and the values that are set for them. Everything else is refused, a
-- column added later included. The name sorts first on purpose: the triggers that stamp times and phases run after
-- it and are not mistaken for the person.
--
-- Idempotent.

-- 1. columns that say whose row it is ----------------------------------------------------------------------
alter table public.tasks add column if not exists created_by uuid references public.profiles(id) on delete set null;
comment on column public.tasks.created_by is
  'The person who made the task, when it was not the owner. Null for the owner, machines and everything older.';

-- Whose words the task carries now. An agent takes a task's text as instructions, so 162 asks this and not who made it.
-- No foreign key: if it were emptied, a colleague's words would pass for the owner's.
alter table public.tasks add column if not exists edited_by uuid;
comment on column public.tasks.edited_by is
  'The person, other than the owner, who last wrote the title or description or assigned the task. Emptied when the owner rewrites the description, or empties it to accept the text.';

alter table public.project_notes add column if not exists author_profile_id uuid
  references public.profiles(id) on delete set null;
alter table public.project_notes drop constraint if exists project_notes_author_kind_check;
alter table public.project_notes add constraint project_notes_author_kind_check
  check (author_kind in ('admin', 'guest', 'agent', 'person'));
comment on column public.project_notes.author_profile_id is
  'The person who wrote the note (author_kind = person). They may change or delete it; other people may not.';

-- 2. the write guard ---------------------------------------------------------------------------------------
-- Arguments: columns for an insert, columns for an update (comma separated), values forced on an insert (json;
-- "$uid", "$person" and "$name" stand for the person). Applies to a signed-in person who is not the owner.
-- Server code has no `auth.uid()` and is not touched.
create or replace function public.member_write_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid := auth.uid();
  v_forced jsonb;
  v_old    jsonb;
  v_bad    text;
begin
  if v_person is null or public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    v_forced := tg_argv[2]::jsonb;
    select string_agg(c.key, ', ' order by c.key) into v_bad
      from jsonb_each(to_jsonb(new)) c
     where c.value <> 'null'::jsonb
       and not (c.key = any (string_to_array(tg_argv[0], ',')))
       and not (v_forced ? c.key)
       and c.key not in ('id', 'created_at', 'updated_at');
    if v_bad is null then
      select coalesce(jsonb_object_agg(f.key, case f.value #>> '{}'
               when '$uid' then to_jsonb(v_person)
               when '$person' then to_jsonb('person:' || v_person::text)
               when '$name' then (select to_jsonb(coalesce(p.name, split_part(p.email, '@', 1)))
                                    from public.profiles p where p.id = v_person)
               else f.value end), '{}'::jsonb)
             || jsonb_build_object('created_at', now(), 'updated_at', now())  -- a table without them ignores them
        into v_forced
        from jsonb_each(v_forced) f;
      new := jsonb_populate_record(new, v_forced);
      return new;
    end if;
  else
    v_old := to_jsonb(old);
    select string_agg(c.key, ', ' order by c.key) into v_bad
      from jsonb_each(to_jsonb(new)) c
     where c.value is distinct from v_old -> c.key
       and not (c.key = any (string_to_array(tg_argv[1], ',')));
    if v_bad is null then
      return new;
    end if;
  end if;

  raise exception 'not_yours_to_set: %.% (ADR-0032 D7)', tg_table_name, v_bad using errcode = '42501';
end;
$$;
comment on function public.member_write_guard() is
  'ADR-0032 D7 — BEFORE INSERT/UPDATE: a person who is not the owner sets only the columns the trigger lists; the rest is forced or refused.';

-- An agent is working on the task, or waits for an answer about it. Until it is done, the task is read-only for
-- everybody but the owner.
create or replace function public.agent_holds_task(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.tasks t
                  where t.id = p_task_id
                    and (t.is_ai_blocker
                         or (t.assignee_type = 'ai' and t.status not in ('done', 'cancelled'))
                         -- one it made for itself and is on now; given to a person, it is that person's
                         or (t.origin = 'mcp' and t.status = 'in_progress' and t.assignee_type = 'unassigned')
                         or exists (select 1 from public.approvals a where a.task_id = t.id and a.decision = 'pending')
                         -- the question is a task of its own, under the one that waits
                         or exists (select 1 from public.tasks c
                                      join public.approvals a on a.task_id = c.id and a.decision = 'pending'
                                     where c.parent_task_id = t.id and c.deleted_at is null)));
$$;
revoke all on function public.agent_holds_task(uuid) from public, anon, authenticated, service_role;

-- Tasks have rules that depend on other rows.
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
     and not exists (select 1 from public.tasks p
                      where p.id = new.parent_task_id and p.project_id = new.project_id
                        and p.deleted_at is null and not public.agent_holds_task(p.id)) then
    raise exception 'parent_not_allowed (ADR-0032 D7)' using errcode = '42501';
  end if;
  return new;
end;
$$;
comment on function public.member_task_guard() is
  'ADR-0032 D7 — a person who is not the owner cannot touch a task an agent holds, assign one to an agent or to somebody who cannot open it, or hang one under another project''s task.';

revoke all on function public.member_write_guard() from public, anon, authenticated, service_role;
revoke all on function public.member_task_guard() from public, anon, authenticated, service_role;

do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('projects', '',
       'name,summary,context_md,goals_md,phase,phase_note',
       '{}'),
      ('tasks',
       'project_id,parent_task_id,title,description_md,status,priority,assignee_type,assignee_id,deadline_at,sort_order',
       'parent_task_id,title,description_md,status,priority,assignee_type,assignee_id,deadline_at,sort_order,deleted_at',
       '{"origin":"ui","source":null,"external_ref":null,"idempotency_key":null,"is_ai_blocker":false,"metadata":{},"result_md":null,"repo_id":null,"started_at":null,"completed_at":null,"archived_at":null,"deleted_at":null,"created_by":"$uid","edited_by":"$uid"}'),
      ('project_notes',
       'project_id,body_md,category,tags,source',
       'body_md,category,tags',
       '{"author_kind":"person","author_label":"$name","author_profile_id":"$uid","share_link_id":null,"author_token_hash":null}'),
      ('project_links',
       'project_id,kind,url,label,sort_order',
       'kind,url,label,sort_order',
       '{"meta":{}}'),
      ('contacts',
       'name,organization_id,job_title,phones,notes_md,tags',
       'name,organization_id,job_title,phones,notes_md,tags',
       '{"archived_at":null,"created_by":"$person"}'),
      ('contact_emails', 'email,contact_id,is_primary', 'is_primary', '{}'),
      ('project_contacts', 'project_id,contact_id,role,is_primary', 'role,is_primary', '{}'),
      ('organizations',
       'name,kind,tax_id,website,phone,notes_md,tags',
       'name,kind,tax_id,website,phone,notes_md,tags',
       '{"archived_at":null,"created_by":"$person"}'),
      ('interactions',
       'kind,direction,occurred_at,duration_min,outcome,subject,summary_md,next_step,next_step_due,project_id,calendar_event_id',
       'direction,occurred_at,duration_min,outcome,subject,summary_md,next_step,next_step_due,calendar_event_id,follow_up_task_id',
       '{"source":"text","created_by":"$person","ai_summary_md":null,"follow_up_task_id":null,"mail_account_id":null,"mail_message_id":null,"mail_mailbox":null,"mail_uid":null,"mail_from":null}'),
      ('interaction_contacts', 'interaction_id,contact_id', '', '{}'),
      ('interaction_transcripts', 'interaction_id,body_md', '', '{}')
    ) as t (tab, on_insert, on_update, forced)
  loop
    execute format('drop trigger if exists a_member_write on public.%I', r.tab);
    execute format('create trigger a_member_write before insert or update on public.%I '
                   'for each row execute function public.member_write_guard(%L, %L, %L)',
                   r.tab, r.on_insert, r.on_update, r.forced);
  end loop;
end $$;

drop trigger if exists a_member_write_task on public.tasks;
create trigger a_member_write_task before insert or update on public.tasks
  for each row execute function public.member_task_guard();

-- 3. the policies ------------------------------------------------------------------------------------------
do $$
declare
  r record;
  t text;
begin
  -- 3a. rows that carry their project: one line each. `part` closes or opens the row.
  for r in
    select * from (values
      ('projects',              'id',         'base'),
      ('project_phase_history', 'project_id', 'base'),
      ('project_tags',          'project_id', 'base'),
      ('board_projects',        'project_id', 'base'),
      ('tasks',                 'project_id', 'work'),
      ('calendar_events',       'project_id', 'work'),
      ('project_notes',         'project_id', 'docs'),
      ('reports',               'project_id', 'docs'),
      ('project_links',         'project_id', 'docs'),
      ('project_repos',         'project_id', 'docs'),
      ('project_contacts',      'project_id', 'clients'),
      ('interactions',          'project_id', 'clients')
    ) as t (tab, col, part)
  loop
    execute format('drop policy if exists member_read on public.%I', r.tab);
    execute format('create policy member_read on public.%I for select to authenticated '
                   'using (%I in (select public.my_projects(%L, ''read'')))', r.tab, r.col, r.part);
  end loop;

  -- 3b. rows that belong to a task.
  foreach t in array array['task_events', 'task_attachments', 'approvals'] loop
    execute format('drop policy if exists member_read on public.%I', t);
    execute format('create policy member_read on public.%I for select to authenticated '
                   'using (task_id in (select public.my_tasks(''read'')))', t);
  end loop;
end $$;

-- 3c. read: the rest, each with its own reason.
drop policy if exists member_read on public.project_edges;  -- a line says that both clouds exist
create policy member_read on public.project_edges for select to authenticated
  using (source_id in (select public.my_projects('base', 'read'))
         and target_id in (select public.my_projects('base', 'read')));

drop policy if exists member_read on public.boards;
create policy member_read on public.boards for select to authenticated
  using (id in (select bp.board_id from public.board_projects bp
                 where bp.project_id in (select public.my_projects('base', 'read'))));

drop policy if exists member_read on public.tags;
create policy member_read on public.tags for select to authenticated
  using (id in (select pt.tag_id from public.project_tags pt
                 where pt.project_id in (select public.my_projects('base', 'read'))));

drop policy if exists member_read on public.regions;  -- a title drawn on the canvas, tied to no project
create policy member_read on public.regions for select to authenticated
  using ((select public.sees_every_project()));

-- The second half of the next policy and of the one for organisations is for `insert … returning`: a function
-- called by a statement does not see the row that the statement is adding.
drop policy if exists member_read on public.contacts;
create policy member_read on public.contacts for select to authenticated
  using (id in (select public.my_contacts('read'))
         or (created_by = 'person:' || (select auth.uid())::text
             and public.my_new_contact(id, created_by, created_at)));
drop policy if exists member_read on public.contact_emails;
create policy member_read on public.contact_emails for select to authenticated
  using (contact_id in (select public.my_contacts('read')));
drop policy if exists member_read on public.organizations;
create policy member_read on public.organizations for select to authenticated
  using (id in (select public.my_organizations('read'))
         or (created_by = 'person:' || (select auth.uid())::text
             and public.my_new_organization(id, created_by, created_at)));
drop policy if exists member_read on public.organization_domains;
create policy member_read on public.organization_domains for select to authenticated
  using (organization_id in (select public.my_organizations('read')));

drop policy if exists member_read on public.interaction_contacts;
create policy member_read on public.interaction_contacts for select to authenticated
  using (interaction_id in (select i.id from public.interactions i
                             where i.project_id in (select public.my_projects('clients', 'read'))));
drop policy if exists member_read on public.interaction_transcripts;
create policy member_read on public.interaction_transcripts for select to authenticated
  using (interaction_id in (select i.id from public.interactions i
                             where i.project_id in (select public.my_projects('clients', 'read'))));
drop policy if exists member_read on public.calendar_event_contacts;
create policy member_read on public.calendar_event_contacts for select to authenticated
  using (event_id in (select e.id from public.calendar_events e
                       where e.project_id in (select public.my_projects('work', 'read')))
         and contact_id in (select public.my_contacts('read')));

drop policy if exists member_read on public.profiles;  -- their own row, to know who they are
create policy member_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) and (select public.is_member()));

-- 3d. write. A lead changes the base.
drop policy if exists member_update on public.projects;
create policy member_update on public.projects for update to authenticated
  using (id in (select public.my_projects('base', 'write')))
  with check (id in (select public.my_projects('base', 'write')));

-- Work. No delete: a task goes to the bin (`deleted_at`), its history and files stay.
drop policy if exists member_insert on public.tasks;
create policy member_insert on public.tasks for insert to authenticated
  with check (project_id in (select public.my_projects('work', 'write')));
drop policy if exists member_update on public.tasks;
create policy member_update on public.tasks for update to authenticated
  using (project_id in (select public.my_projects('work', 'write')))
  with check (project_id in (select public.my_projects('work', 'write')));

-- Documents. A note is changed and deleted by whoever wrote it.
drop policy if exists member_insert on public.project_notes;
create policy member_insert on public.project_notes for insert to authenticated
  with check (project_id in (select public.my_projects('docs', 'write')));
drop policy if exists member_update on public.project_notes;
create policy member_update on public.project_notes for update to authenticated
  using (author_profile_id = (select auth.uid()) and project_id in (select public.my_projects('docs', 'write')))
  with check (author_profile_id = (select auth.uid()) and project_id in (select public.my_projects('docs', 'write')));
drop policy if exists member_delete on public.project_notes;
create policy member_delete on public.project_notes for delete to authenticated
  using (author_profile_id = (select auth.uid()) and project_id in (select public.my_projects('docs', 'write')));

drop policy if exists member_insert on public.project_links;
create policy member_insert on public.project_links for insert to authenticated
  with check (project_id in (select public.my_projects('docs', 'write')));
drop policy if exists member_update on public.project_links;
create policy member_update on public.project_links for update to authenticated
  using (project_id in (select public.my_projects('docs', 'write')))
  with check (project_id in (select public.my_projects('docs', 'write')));
drop policy if exists member_delete on public.project_links;
create policy member_delete on public.project_links for delete to authenticated
  using (project_id in (select public.my_projects('docs', 'write')));

-- Clients. A link gives whoever has Clients on that project the whole card, so it takes write on both sides:
-- with read alone, linking a card into one's own project would be a way to change it.
drop policy if exists member_insert on public.contacts;
create policy member_insert on public.contacts for insert to authenticated
  with check (exists (select public.my_projects('clients', 'write'))
              and (organization_id is null or organization_id in (select public.my_organizations('write'))));
drop policy if exists member_update on public.contacts;
create policy member_update on public.contacts for update to authenticated
  using (id in (select public.my_contacts('write')))
  with check (id in (select public.my_contacts('write'))
              and (organization_id is null or organization_id in (select public.my_organizations('write'))));

drop policy if exists member_insert on public.contact_emails;
create policy member_insert on public.contact_emails for insert to authenticated
  with check (contact_id in (select public.my_contacts('write')));
drop policy if exists member_update on public.contact_emails;
create policy member_update on public.contact_emails for update to authenticated
  using (contact_id in (select public.my_contacts('write')))
  with check (contact_id in (select public.my_contacts('write')));
drop policy if exists member_delete on public.contact_emails;
create policy member_delete on public.contact_emails for delete to authenticated
  using (contact_id in (select public.my_contacts('write')));

drop policy if exists member_insert on public.project_contacts;
create policy member_insert on public.project_contacts for insert to authenticated
  with check (project_id in (select public.my_projects('clients', 'write'))
              and contact_id in (select public.my_contacts('write')));
drop policy if exists member_update on public.project_contacts;
create policy member_update on public.project_contacts for update to authenticated
  using (project_id in (select public.my_projects('clients', 'write')))
  with check (project_id in (select public.my_projects('clients', 'write')));
drop policy if exists member_delete on public.project_contacts;
create policy member_delete on public.project_contacts for delete to authenticated
  using (project_id in (select public.my_projects('clients', 'write')));

drop policy if exists member_insert on public.organizations;
create policy member_insert on public.organizations for insert to authenticated
  with check (exists (select public.my_projects('clients', 'write')));
drop policy if exists member_update on public.organizations;
create policy member_update on public.organizations for update to authenticated
  using (id in (select public.my_organizations('write')))
  with check (id in (select public.my_organizations('write')));

drop policy if exists member_insert on public.interactions;
create policy member_insert on public.interactions for insert to authenticated
  with check (project_id in (select public.my_projects('clients', 'write'))
              and (calendar_event_id is null or calendar_event_id in (
                    select e.id from public.calendar_events e
                     where e.project_id in (select public.my_projects('work', 'read')))));
drop policy if exists member_update on public.interactions;
create policy member_update on public.interactions for update to authenticated
  using (created_by = 'person:' || (select auth.uid())::text
         and project_id in (select public.my_projects('clients', 'write')))
  with check (created_by = 'person:' || (select auth.uid())::text
              and project_id in (select public.my_projects('clients', 'write'))
              and (calendar_event_id is null or calendar_event_id in (
                    select e.id from public.calendar_events e
                     where e.project_id in (select public.my_projects('work', 'read'))))
              and (follow_up_task_id is null or follow_up_task_id in (select public.my_tasks('read'))));
drop policy if exists member_delete on public.interactions;
create policy member_delete on public.interactions for delete to authenticated
  using (created_by = 'person:' || (select auth.uid())::text
         and project_id in (select public.my_projects('clients', 'write')));

drop policy if exists member_insert on public.interaction_contacts;
create policy member_insert on public.interaction_contacts for insert to authenticated
  with check (interaction_id in (select i.id from public.interactions i
                                  where i.created_by = 'person:' || (select auth.uid())::text
                                    and i.project_id in (select public.my_projects('clients', 'write')))
              and contact_id in (select public.my_contacts('read')));
drop policy if exists member_delete on public.interaction_contacts;
create policy member_delete on public.interaction_contacts for delete to authenticated
  using (interaction_id in (select i.id from public.interactions i
                             where i.created_by = 'person:' || (select auth.uid())::text
                               and i.project_id in (select public.my_projects('clients', 'write'))));
drop policy if exists member_insert on public.interaction_transcripts;
create policy member_insert on public.interaction_transcripts for insert to authenticated
  with check (interaction_id in (select i.id from public.interactions i
                                  where i.created_by = 'person:' || (select auth.uid())::text
                                    and i.project_id in (select public.my_projects('clients', 'write'))));

-- 4. history says who ---------------------------------------------------------------------------------------
-- A person writes no event directly: an event vouches for a worker's card (ADR-0031), so its author and its
-- content are the server's. Comments and the app's own bookkeeping go through this function.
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
    when 'restored' then '{}'::jsonb
    -- Names of columns, nothing else.
    when 'update' then jsonb_build_object('fields', (
      select coalesce(jsonb_agg(f.name order by f.name), '[]'::jsonb)
        from (select distinct e.value #>> '{}' as name
                from jsonb_array_elements(case when jsonb_typeof(p_payload -> 'fields') = 'array'
                                               then p_payload -> 'fields' else '[]'::jsonb end) e) f
       where f.name in ('title', 'description_md', 'status', 'priority', 'deadline_at', 'assignee_id',
                        'assignee_type', 'parent_task_id', 'sort_order')))
    -- Undo brings these back, so they must be of this task.
    when 'deleted' then jsonb_build_object('children', (
      select coalesce(jsonb_agg(c.id), '[]'::jsonb) from public.tasks c
       where c.parent_task_id = p_task_id
         and c.id::text in (select e.value #>> '{}'
                              from jsonb_array_elements(case when jsonb_typeof(p_payload -> 'children') = 'array'
                                                             then p_payload -> 'children' else '[]'::jsonb end) e)))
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

-- The status event was written with the rights of whoever changed the status, and another person has none on
-- `task_events`. It now runs as its owner and names the person; for the owner and the server nothing changes.
create or replace function public.tasks_log_status_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    insert into public.task_events (task_id, type, actor, payload)
    values (
      new.id,
      'status',
      case when public.is_member() then 'person:' || auth.uid()::text
           else coalesce(nullif(current_setting('torrelume.actor', true), ''), 'system') end,
      jsonb_build_object('from', old.status, 'to', new.status)
    );
  end if;
  return null;
end;
$$;
revoke all on function public.tasks_log_status_change() from public, anon, authenticated, service_role;

create or replace function public.projects_phase_stamp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.phase_updated_at := now();
  new.phase_updated_by := coalesce(
    nullif(current_setting('torrelume.phase_actor', true), ''),
    case when public.is_admin() then 'owner'
         when public.is_member() then 'person:' || auth.uid()::text
         else 'system' end
  );
  return new;
end;
$$;
