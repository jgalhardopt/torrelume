-- ADR-0032 D9, D10 — somebody joins, somebody leaves.
--
-- The account itself is the auth server's: the app makes it with the service key once the owner has entered a name
-- and an address (sign-up stays closed). What follows is here, in one transaction each, and only for the owner:
--
--   person_admit(profile, name)     a `viewer` becomes a `member` with a name and an agent row to assign tasks to; a
--                                   person whose access had ended comes back, without the access they had
--   person_close(profile, tasks_to) access ends: from the next query on every member rule answers nothing, in open
--                                   sessions too. Grants and departments go, open tasks pass to somebody or to nobody,
--                                   and the person can no longer be assigned one. Nothing is deleted: history keeps
--                                   its author.
--
-- Idempotent.

create or replace function public.person_admit(p_profile_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_role text;
  v_slug text;
begin
  if not public.is_admin() then
    raise exception 'only the owner lets people in' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 80 then
    raise exception 'a name has 1 to 80 characters' using errcode = '22023';
  end if;
  select p.role into v_role from public.profiles p where p.id = p_profile_id for update;
  if v_role is null then
    raise exception 'no such person' using errcode = 'P0002';
  end if;
  if v_role = 'admin' then
    raise exception 'the owner is not a member' using errcode = '22023';
  end if;

  update public.profiles set role = 'member', name = v_name, closed_at = null where id = p_profile_id;

  update public.agents set name = v_name, active = true where profile_id = p_profile_id;
  if not found then
    -- Accents first: how `lower` treats them depends on the database's locale.
    v_slug := btrim(left(regexp_replace(lower(translate(v_name,
                'áàâãäåçéèêëíìîïñóòôõöúùûüýÁÀÂÃÄÅÇÉÈÊËÍÌÎÏÑÓÒÔÕÖÚÙÛÜÝ',
                'aaaaaaceeeeiiiinooooouuuuyaaaaaaceeeeiiiinooooouuuuy')), '[^a-z0-9]+', '-', 'g'), 40), '-');
    -- The reserved ones (src/lib/agents/slug.ts): the app takes `owner` for the owner.
    if v_slug in ('', 'owner', 'atlas', 'admin', 'torrelume') or exists (select 1 from public.agents a where a.slug = v_slug) then
      v_slug := btrim(v_slug || '-' || left(replace(p_profile_id::text, '-', ''), 8), '-');
    end if;
    insert into public.agents (slug, name, kind, profile_id) values (v_slug, v_name, 'human', p_profile_id);
  end if;
end;
$$;

create or replace function public.person_close(p_profile_id uuid, p_tasks_to uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agent uuid;
  v_moved integer := 0;
begin
  if not public.is_admin() then
    raise exception 'only the owner ends access' using errcode = '42501';
  end if;
  perform 1 from public.profiles p where p.id = p_profile_id and p.role = 'member' for update;
  if not found then
    raise exception 'no such person' using errcode = 'P0002';
  end if;

  update public.profiles set closed_at = coalesce(closed_at, now()) where id = p_profile_id;
  delete from public.access_grants where profile_id = p_profile_id;
  delete from public.team_members where profile_id = p_profile_id;

  select a.id into v_agent from public.agents a where a.profile_id = p_profile_id;
  if v_agent is not null then
    if p_tasks_to is not null and not exists (
      select 1 from public.agents a left join public.profiles p on p.id = a.profile_id
       where a.id = p_tasks_to and a.id <> v_agent and a.kind = 'human' and a.active and p.closed_at is null) then
      raise exception 'tasks can go to a person who is here' using errcode = '22023';
    end if;
    -- A task goes over only where its new owner can open it; the rest is left to nobody.
    update public.tasks t
       set assignee_id = case when x.ok then p_tasks_to end,
           assignee_type = case when x.ok then 'human' else 'unassigned' end::public.assignee_type
      from (select t2.id, p_tasks_to is not null and (a.profile_id is null
                     or public.person_can(a.profile_id, t2.project_id, 'work', 'read')) as ok
              from public.tasks t2 left join public.agents a on a.id = p_tasks_to
             where t2.assignee_id = v_agent and t2.deleted_at is null and t2.status not in ('done', 'cancelled')) x
     where t.id = x.id;
    get diagnostics v_moved = row_count;
    update public.agents set active = false where id = v_agent;
  end if;
  return v_moved;
end;
$$;

comment on function public.person_admit(uuid, text) is
  'ADR-0032 D9 — the owner lets a person in: role member, a name, a human agent. Gives no access by itself.';
comment on function public.person_close(uuid, uuid) is
  'ADR-0032 D10 — the owner ends a person''s access; returns how many open tasks were passed on or left to nobody.';

revoke all on function public.person_admit(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.person_close(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.person_admit(uuid, text) to authenticated;
grant execute on function public.person_close(uuid, uuid) to authenticated;
