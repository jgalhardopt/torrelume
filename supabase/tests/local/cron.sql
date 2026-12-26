-- Stand-in for pg_cron: it keeps the jobs and never runs one.
create schema cron;
grant usage on schema cron to postgres;
create table cron.job (
  jobid bigserial primary key, schedule text not null, command text not null,
  username text not null default current_user, active boolean not null default true, jobname text
);
create unique index jobname_username_uniq on cron.job (jobname, username);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as $$
  insert into cron.job (jobname, schedule, command) values (job_name, schedule, command)
  on conflict (jobname, username) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid
$$;
grant all on cron.job to postgres;
grant usage on sequence cron.job_jobid_seq to postgres;
set allow_system_table_mods = on;
insert into pg_extension (oid, extname, extowner, extnamespace, extrelocatable, extversion)
select 90003, 'pg_cron', r.oid, 'pg_catalog'::regnamespace, false, 'stub'
  from pg_roles r where r.rolname = 'supabase_admin';
reset allow_system_table_mods;
