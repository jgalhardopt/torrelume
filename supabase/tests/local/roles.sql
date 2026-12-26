-- Cluster roles as on Supabase: supabase_admin is the superuser, and `postgres`, which runs the
-- migrations, is not one. Run once per throwaway cluster, as supabase_admin.
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit;
grant anon, authenticated, service_role to authenticator;
create role postgres login nosuperuser createdb createrole replication bypassrls;
create role supabase_auth_admin login noinherit createrole;
create role supabase_storage_admin login noinherit createrole;
create role supabase_functions_admin login noinherit createrole;
create role dashboard_user nologin;
grant anon, authenticated, service_role to postgres with admin option;
-- Stands in for supautils.policy_grants, which lets postgres write policies on storage.objects.
grant supabase_storage_admin to postgres;
-- The image's second database (analytics and pooler); the hardening script closes it.
create database _supabase;
