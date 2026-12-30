-- ADR-0032 D7 — what the server asks before it does something for a person.
--
--   may_write_task(task)     may the caller change this task and its files? The server signs, stores and deletes files with
--                            the service key, which no row rule stops, so it asks this first, in the caller's session.
--   person_task_event(…)     161's, with one change: a deletion names the subtasks at every depth, not only the first, so an
--                            undo brings all of them back.
--   person_new_contact(…)    a new card, its addresses and its place in the project, all or nothing. The app undoes a half-made
--                            card by deleting it, which only the owner may do.
--   project_links            another address empties what was cached about the old one; `meta` is not a person's to write.
--   agent_task_json(…)       044's, plus `colleague_text`: somebody other than the owner wrote what the task says.
--
-- Idempotent.

create or replace function public.may_write_task(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_admin()
      or (p_task_id in (select public.my_tasks('write')) and not public.agent_holds_task(p_task_id));
$$;
revoke all on function public.may_write_task(uuid) from public, anon, authenticated, service_role;
grant execute on function public.may_write_task(uuid) to authenticated;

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
      with recursive below as (
        select t.id from public.tasks t where t.parent_task_id = p_task_id
        union
        select t.id from public.tasks t join below b on t.parent_task_id = b.id
      )
      select coalesce(jsonb_agg(c.id), '[]'::jsonb) from below c
       where c.id::text in (select e.value #>> '{}'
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

-- The caller's rights and the write guards of 161 apply to every step.
create or replace function public.person_new_contact(
  p_project_id uuid, p_name text, p_job_title text, p_phones text[], p_emails text[], p_role text, p_is_primary boolean)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.contacts (name, job_title, phones)
  values (p_name, p_job_title, coalesce(p_phones, '{}')) returning id into v_id;
  insert into public.contact_emails (email, contact_id, is_primary)
  select e.email, v_id, e.n = 1 from unnest(p_emails) with ordinality e (email, n);
  if p_is_primary then
    update public.project_contacts set is_primary = false where project_id = p_project_id and is_primary;
  end if;
  insert into public.project_contacts (project_id, contact_id, role, is_primary)
  values (p_project_id, v_id, p_role, coalesce(p_is_primary, false));
  return v_id;
end;
$$;
revoke all on function public.person_new_contact(uuid, text, text, text[], text[], text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.person_new_contact(uuid, text, text, text[], text[], text, boolean) to authenticated;

-- Runs after `a_member_write` (triggers go by name), so the guard does not take it for the person's own change.
create or replace function public.project_link_forget_meta()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.url is distinct from old.url and new.meta is not distinct from old.meta then
    new.meta := '{}'::jsonb;
  end if;
  return new;
end;
$$;
revoke all on function public.project_link_forget_meta() from public, anon, authenticated, service_role;
drop trigger if exists project_link_forget_meta on public.project_links;
create trigger project_link_forget_meta before update on public.project_links
  for each row execute function public.project_link_forget_meta();

create or replace function public.agent_task_json(
  p_task     jsonb,
  p_detail   boolean default false,
  p_body_max integer default 4000
) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_task -> 'id',
    'title', p_task -> 'title',
    'status', p_task -> 'status',
    'priority', p_task -> 'priority',
    'is_ai_blocker', p_task -> 'is_ai_blocker',
    'deadline_at', p_task -> 'deadline_at',
    'assignee', (select a.slug from public.agents a where a.id = (p_task ->> 'assignee_id')::uuid),
    'parent_task_id', p_task -> 'parent_task_id',
    'external_ref', p_task -> 'external_ref',
    'origin', p_task -> 'origin',
    'source', p_task -> 'source',
    'colleague_text', (p_task ->> 'edited_by') is not null,  -- 165
    'created_at', p_task -> 'created_at',
    'updated_at', p_task -> 'updated_at',
    'completed_at', p_task -> 'completed_at'
  ) || case when coalesce(p_detail, false) then jsonb_build_object(
    'description_md', left(p_task ->> 'description_md', p_body_max),
    'result_md', left(p_task ->> 'result_md', p_body_max),
    'truncated', to_jsonb(array_remove(array[
      case when char_length(p_task ->> 'description_md') > p_body_max then 'description_md' end,
      case when char_length(p_task ->> 'result_md') > p_body_max then 'result_md' end
    ], null))
  ) else '{}'::jsonb end;
$$;
revoke all on function public.agent_task_json(jsonb, boolean, integer) from public, anon, authenticated, service_role;
