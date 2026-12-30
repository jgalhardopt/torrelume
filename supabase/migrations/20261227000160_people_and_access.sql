-- ADR-0032 — people, departments and what each may open.
--
-- Until now the only person in the database was the owner (`profiles.role = 'admin'`), and nothing here
-- changes that person: `is_admin()` and every `admin_*` policy stay as they are. This file adds the others.
--
--   profiles          gains `role = 'member'`, a name, and `closed_at` (access ended; the row stays, so history
--                     keeps its author). `viewer` is still "signed in, sees nothing".
--   teams             departments; `team_members` says who is in them. A person may be in several.
--   access_grants     one row gives one person or one department access to one project, or to every project
--                     (`project_id is null`, future ones included): a level for each part, and `lead`.
--
-- A project has a base (seen with any grant, changed by a lead) and four parts: work, docs, clients, money.
-- Several grants add up and the strongest wins. There is no "deny".
--
-- `member_projects()` is the one place that says what a person may open. The policies of the next file ask it
-- through `my_projects()` and its helpers, which answer only for the caller and answer nothing for the owner
-- (whose own policies already allow everything) and for somebody whose access has ended.
--
-- Additive and idempotent. With no member row, no result of any query changes.

do $$
begin
  if to_regtype('public.access_level') is null then
    create type public.access_level as enum ('none', 'read', 'write');  -- the order matters: >= compares
  end if;
  if to_regtype('public.access_part') is null then
    create type public.access_part as enum ('base', 'work', 'docs', 'clients', 'money');
  end if;
end $$;

-- 1. people --------------------------------------------------------------------------------------------
alter table public.profiles add column if not exists name text;
alter table public.profiles add column if not exists closed_at timestamptz;
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('admin', 'member', 'viewer'));
alter table public.profiles drop constraint if exists profiles_name_check;
alter table public.profiles add constraint profiles_name_check
  check (name is null or char_length(btrim(name)) between 1 and 80);
-- The owner cannot be closed by accident: `is_admin()` does not look at `closed_at`.
alter table public.profiles drop constraint if exists profiles_owner_is_open;
alter table public.profiles add constraint profiles_owner_is_open check (role <> 'admin' or closed_at is null);

comment on column public.profiles.role is
  'admin = the owner; member = somebody the owner invited, who sees what access_grants gives; viewer = signed in, sees nothing.';
comment on column public.profiles.closed_at is
  'Access ended (ADR-0032 D10). Every member rule answers nothing from then on, even in an open session.';

-- Tasks are assigned to `agents`; this ties a human one to the person who signs in.
alter table public.agents add column if not exists profile_id uuid references public.profiles(id) on delete set null;
create unique index if not exists agents_profile_idx on public.agents (profile_id) where profile_id is not null;
alter table public.agents drop constraint if exists agents_profile_is_human;
alter table public.agents add constraint agents_profile_is_human check (profile_id is null or kind = 'human');

-- 2. departments ---------------------------------------------------------------------------------------
create table if not exists public.teams (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);
create unique index if not exists teams_name_ci_idx on public.teams (lower(btrim(name)));

create table if not exists public.team_members (
  team_id    uuid not null references public.teams(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (team_id, profile_id)
);
create index if not exists team_members_profile_idx on public.team_members (profile_id);

-- 3. grants --------------------------------------------------------------------------------------------
create table if not exists public.access_grants (
  id         uuid primary key default gen_random_uuid(),
  profile_id uuid references public.profiles(id) on delete cascade,
  team_id    uuid references public.teams(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  lead       boolean not null default false,
  work       public.access_level not null default 'none',
  docs       public.access_level not null default 'none',
  clients    public.access_level not null default 'none',
  money      public.access_level not null default 'none',
  preset     text not null default 'custom' check (preset in ('lead', 'team', 'accounts', 'reader', 'custom')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint access_grants_one_subject check (num_nonnulls(profile_id, team_id) = 1),
  constraint access_grants_once unique nulls not distinct (profile_id, team_id, project_id)
);
create index if not exists access_grants_team_idx on public.access_grants (team_id) where team_id is not null;
create index if not exists access_grants_project_idx on public.access_grants (project_id);

comment on table public.access_grants is
  'ADR-0032 D3 — access of one person or one department to one project, or to every project (project_id is null): a level per part, and lead (may change the base). Grants add up; the strongest wins.';
comment on column public.access_grants.preset is
  'Which shortcut filled the levels in, for the screen. It gives nothing by itself.';

do $$
declare
  t text;
begin
  foreach t in array array['teams', 'team_members', 'access_grants'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select on public.%I to service_role', t);
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format('create policy admin_all on public.%I for all to authenticated '
                   'using ((select public.is_admin())) with check ((select public.is_admin()))', t);
  end loop;
end $$;

-- 4. the rule -----------------------------------------------------------------------------------------
-- Internal: nobody may call it, because it answers for any person.
create or replace function public.member_projects(
  p_person uuid, p_part public.access_part, p_level public.access_level)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select g.project_id
      from public.access_grants g
     where exists (select 1 from public.profiles p
                    where p.id = p_person and p.role = 'member' and p.closed_at is null)
       and (g.profile_id = p_person
            or g.team_id in (select tm.team_id from public.team_members tm where tm.profile_id = p_person))
       and case p_part
             when 'base' then p_level <> 'write' or g.lead
             when 'work' then g.work >= p_level
             when 'docs' then g.docs >= p_level
             when 'clients' then g.clients >= p_level
             when 'money' then g.money >= p_level
           end
       and p_level <> 'none'
  )
  select p.id from public.projects p where exists (select 1 from mine where mine.project_id is null)
  union
  select mine.project_id from mine where mine.project_id is not null;
$$;
comment on function public.member_projects(uuid, public.access_part, public.access_level) is
  'ADR-0032 D7 — the projects where this person has at least this level on this part. Nothing for the owner, a viewer or a closed person. Internal.';

create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles p
                  where p.id = auth.uid() and p.role = 'member' and p.closed_at is null);
$$;

create or replace function public.my_projects(p_part public.access_part, p_level public.access_level)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select public.member_projects(auth.uid(), p_part, p_level);
$$;
comment on function public.my_projects(public.access_part, public.access_level) is
  'ADR-0032 D7 — for policies: `project_id in (select public.my_projects(''work'', ''read''))`. Runs once per query.';

create or replace function public.my_tasks(p_level public.access_level)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.tasks t
   where t.project_id in (select public.member_projects(auth.uid(), 'work', p_level));
$$;

-- A contact is one card for all projects (ADR-0032 D2): seen when it is in a project whose Clients the person
-- has. Between making a contact and putting it in a project it is in none, so its maker sees it for that time: an
-- hour, and only while it is in no project. Otherwise whoever made a card would keep it after losing the project.
create or replace function public.my_new_contact(p_id uuid, p_created_by text, p_created_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_created_by = 'person:' || auth.uid()::text and p_created_at > now() - interval '1 hour'
     and not exists (select 1 from public.project_contacts pc where pc.contact_id = p_id)
     and exists (select 1 from public.member_projects(auth.uid(), 'clients', 'write'));
$$;

-- The same for an organisation, which is seen through its contacts.
create or replace function public.my_new_organization(p_id uuid, p_created_by text, p_created_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_created_by = 'person:' || auth.uid()::text and p_created_at > now() - interval '1 hour'
     and not exists (select 1 from public.contacts c where c.organization_id = p_id)
     and exists (select 1 from public.member_projects(auth.uid(), 'clients', 'write'));
$$;

create or replace function public.my_contacts(p_level public.access_level)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select pc.contact_id from public.project_contacts pc
   where pc.project_id in (select public.member_projects(auth.uid(), 'clients', p_level))
  union
  select c.id from public.contacts c
   where c.created_by = 'person:' || auth.uid()::text and public.my_new_contact(c.id, c.created_by, c.created_at);
$$;

create or replace function public.my_organizations(p_level public.access_level)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.organization_id from public.contacts c
   where c.organization_id is not null and c.id in (select public.my_contacts(p_level))
  union
  select o.id from public.organizations o
   where o.created_by = 'person:' || auth.uid()::text
     and public.my_new_organization(o.id, o.created_by, o.created_at);
$$;

create or replace function public.sees_every_project()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_member() and exists (
    select 1 from public.access_grants g
     where g.project_id is null
       and (g.profile_id = auth.uid()
            or g.team_id in (select tm.team_id from public.team_members tm where tm.profile_id = auth.uid())));
$$;

-- What the screens ask: the caller's own rights, one row per project. Nothing for the owner.
create or replace function public.my_access()
returns table (project_id uuid, lead boolean, work public.access_level, docs public.access_level,
               clients public.access_level, money public.access_level)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, bool_or(g.lead), max(g.work), max(g.docs), max(g.clients), max(g.money)
    from public.access_grants g
    join public.projects p on g.project_id is null or p.id = g.project_id
   where public.is_member()
     and (g.profile_id = auth.uid()
          or g.team_id in (select tm.team_id from public.team_members tm where tm.profile_id = auth.uid()))
   group by p.id;
$$;

-- Names for "assigned to" without opening `agents`, which holds chat ids and worker profiles.
create or replace function public.agent_names()
returns table (id uuid, name text, kind public.agent_kind, active boolean, profile_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.name, a.kind, a.active, a.profile_id
    from public.agents a
   where public.is_member() or public.is_admin();
$$;

-- For server code that has no session of the person (ADR-0032 D5a, D7). The owner may do everything.
create or replace function public.person_can(
  p_person uuid, p_project uuid, p_part public.access_part, p_level public.access_level)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = p_person and p.role = 'admin')
      or p_project in (select public.member_projects(p_person, p_part, p_level));
$$;

-- 5. who may call what ---------------------------------------------------------------------------------
-- The hardening script lists the same functions (torrelume_guard.public_execute_allowed). Run it after this file:
-- its repair takes away what it does not know, and a policy that cannot call its function fails for everybody.
revoke all on function public.member_projects(uuid, public.access_part, public.access_level) from public, anon, authenticated, service_role;
revoke all on function public.is_member() from public, anon, authenticated, service_role;
revoke all on function public.my_projects(public.access_part, public.access_level) from public, anon, authenticated, service_role;
revoke all on function public.my_tasks(public.access_level) from public, anon, authenticated, service_role;
revoke all on function public.my_new_contact(uuid, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.my_new_organization(uuid, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.my_contacts(public.access_level) from public, anon, authenticated, service_role;
revoke all on function public.my_organizations(public.access_level) from public, anon, authenticated, service_role;
revoke all on function public.sees_every_project() from public, anon, authenticated, service_role;
revoke all on function public.my_access() from public, anon, authenticated, service_role;
revoke all on function public.agent_names() from public, anon, authenticated, service_role;
revoke all on function public.person_can(uuid, uuid, public.access_part, public.access_level) from public, anon, authenticated, service_role;
grant execute on function public.is_member() to authenticated;
grant execute on function public.my_projects(public.access_part, public.access_level) to authenticated;
grant execute on function public.my_tasks(public.access_level) to authenticated;
grant execute on function public.my_new_contact(uuid, text, timestamptz) to authenticated;
grant execute on function public.my_new_organization(uuid, text, timestamptz) to authenticated;
grant execute on function public.my_contacts(public.access_level) to authenticated;
grant execute on function public.my_organizations(public.access_level) to authenticated;
grant execute on function public.sees_every_project() to authenticated;
grant execute on function public.my_access() to authenticated;
grant execute on function public.agent_names() to authenticated;
grant execute on function public.person_can(uuid, uuid, public.access_part, public.access_level) to service_role;

-- 6. every change of access is on record ----------------------------------------------------------------
create or replace function public.access_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'created_at' - 'email' - 'name' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'created_at' - 'email' - 'name' end;
begin
  if tg_op = 'UPDATE' and v_old = v_new then
    return null;
  end if;
  -- No name or address: the log can never be erased.
  insert into public.audit_log (actor_kind, action, resource, project_id, outcome, metadata)
  values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
          'access.' || lower(tg_op), tg_table_name || ':' || coalesce(v_new ->> 'id', v_old ->> 'id', v_new ->> 'team_id', v_old ->> 'team_id'),
          coalesce(v_new ->> 'project_id', v_old ->> 'project_id')::uuid, 'allowed', jsonb_strip_nulls(jsonb_build_object('from', v_old, 'to', v_new)));
  return null;
end;
$$;
revoke all on function public.access_audit() from public, anon, authenticated, service_role;

drop trigger if exists access_audit on public.access_grants;
create trigger access_audit after insert or update or delete on public.access_grants
  for each row execute function public.access_audit();
drop trigger if exists access_audit on public.team_members;
create trigger access_audit after insert or update or delete on public.team_members
  for each row execute function public.access_audit();
-- A sign-up creates a `viewer`, which gives nothing: only a change of role or an end of access is recorded.
drop trigger if exists access_audit on public.profiles;
create trigger access_audit after update of role, closed_at on public.profiles
  for each row when (old.role is distinct from new.role or old.closed_at is distinct from new.closed_at)
  execute function public.access_audit();
