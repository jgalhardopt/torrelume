-- What the API roles may do in schema public, one line per table or function. TRUNCATE is left out (no
-- API issues it), and so are trigger functions, extension functions and identity sequences: a caller
-- needs no grant on those.
select c.relname || ' ' || r.role || ' '
       || string_agg(p.priv, ',' order by p.priv) filter (where has_table_privilege(r.role, c.oid, p.priv))
  from pg_class c
 cross join (values ('anon'), ('authenticated'), ('service_role')) r (role)
 cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) p (priv)
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
 group by c.relname, r.role
having bool_or(has_table_privilege(r.role, c.oid, p.priv))
union all
select c.relname || ' ' || r.role || ' read'
  from pg_class c
 cross join (values ('anon'), ('authenticated'), ('service_role')) r (role)
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm') and has_table_privilege(r.role, c.oid, 'SELECT')
union all
select f.oid::regprocedure || ' ' || r.role
  from pg_proc f
 cross join (values ('anon'), ('authenticated'), ('service_role')) r (role)
 where f.pronamespace = 'public'::regnamespace
   and f.prorettype <> 'trigger'::regtype
   and has_function_privilege(r.role, f.oid, 'EXECUTE')
   and not exists (select 1 from pg_depend d where d.objid = f.oid and d.deptype = 'e')
 order by 1;
