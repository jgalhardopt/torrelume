-- docs/01-DATA-MODEL.md §5
-- Admin (profiles.role = 'admin') can do everything. anon and non-admin
-- authenticated users can do nothing. Guests, agents, Atlas and webhooks never
-- use the anon/authenticated roles: server code uses the service role (which
-- bypasses RLS) and enforces scope in TypeScript — see docs/02 §1.2 and §5.

alter table public.profiles        enable row level security;
alter table public.agents          enable row level security;
alter table public.api_keys        enable row level security;
alter table public.projects        enable row level security;
alter table public.project_edges   enable row level security;
alter table public.tasks           enable row level security;
alter table public.task_events     enable row level security;
alter table public.approvals       enable row level security;
alter table public.atlas_decisions enable row level security;
alter table public.share_links     enable row level security;

-- security definer: the function reads profiles, which is itself RLS-protected by
-- a policy that calls this function. Without definer rights that recurses.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'admin'
  );
$$;

comment on function public.is_admin() is 'True when the current auth user has profiles.role = admin.';

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- One policy per table, same shape.
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles','agents','api_keys','projects','project_edges',
    'tasks','task_events','approvals','atlas_decisions','share_links'
  ] loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format(
      'create policy admin_all on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
      t
    );
    -- anon holds no policy at all, and no grants either.
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

revoke all on public.project_stats from anon;
grant select on public.project_stats to authenticated;
