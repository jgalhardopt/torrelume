-- Closes promote_admin() to signed-in users; src/test/rls/rls.test.ts checks it.
--
-- Supabase's default privileges grant EXECUTE on every new public function to
-- anon, authenticated and service_role explicitly. `revoke ... from public`
-- (000010) does not undo those explicit grants, so any signed-in user could call
-- promote_admin() over PostgREST RPC and make themselves admin.
--
-- promote_admin is service_role-only. is_admin() stays callable by
-- authenticated (RLS policies depend on it) but not by anon.

revoke all on function public.promote_admin(text) from public, anon, authenticated;
grant execute on function public.promote_admin(text) to service_role;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

-- Stop the default from reintroducing this for future functions.
alter default privileges in schema public revoke execute on functions from anon;
