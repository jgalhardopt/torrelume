-- Admin bootstrap.
--
-- Until now a new auth user had no profiles row, so the operator had to insert the admin's row
-- by hand. This migration closes that gap.
--
-- 1. public.handle_new_user(): AFTER INSERT on auth.users creates the matching
--    public.profiles row. role defaults to 'viewer' (profiles.role column default, see
--    20260916000003_tables.sql) -- nobody is admin just by signing in.
-- 2. public.promote_admin(email text): security definer, EXECUTE revoked from public and
--    granted only to service_role, sets profiles.role = 'admin' for that email. Lets the
--    operator bootstrap the first admin from the SQL editor (which runs as a role that has
--    service_role privileges) after the first magic-link login, without ever needing a
--    client-side RLS path to self-promote.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do nothing;

  return new;
end;
$$;
comment on function public.handle_new_user() is
  'Creates a public.profiles row (role defaults to viewer) for every new auth.users row.';

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.promote_admin(email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
     set role = 'admin'
   where profiles.email = promote_admin.email;

  if not found then
    raise notice 'promote_admin: no profiles row for %; sign in once first, then re-run', email;
  end if;
end;
$$;
comment on function public.promote_admin(text) is
  'Operator bootstrap: set profiles.role = admin for an email after its first magic-link login. service_role only.';

-- Nobody but service_role may call this -- it is a one-shot operator tool run from the SQL
-- editor / service-role session, never exposed to the browser or the publishable key.
revoke all on function public.promote_admin(text) from public;
grant execute on function public.promote_admin(text) to service_role;
