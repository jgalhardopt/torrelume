-- 151 — mail_rules_reorder: the whole order in one statement, under the caller's RLS.
begin;
set local search_path = tests, public, extensions;
select plan(5);

select tests.make_user('rules-admin@example.test', true) as admin_id \gset
select tests.make_user('rules-other@example.test', false) as other_id \gset
insert into public.mail_rules (name, subject_contains, mark_read, sort_order)
values ('rule-a', 'a', true, 0), ('rule-b', 'b', true, 1), ('rule-c', 'c', true, 2);
select id as a from public.mail_rules where name = 'rule-a' \gset
select id as b from public.mail_rules where name = 'rule-b' \gset
select id as c from public.mail_rules where name = 'rule-c' \gset
create function pg_temp.names() returns text language sql as $$
  select string_agg(name, ' ' order by sort_order) from public.mail_rules where name like 'rule-%';
$$;

select is(tests.sqlstate_as('authenticated', format($$select public.mail_rules_reorder(array[%L, %L, %L]::uuid[])$$,
                                                    :'c', :'a', :'b'), tests.claims(:'admin_id')),
          '00000', 'the admin session may reorder');
select is(pg_temp.names(), 'rule-c rule-a rule-b', 'the rules are in the order given');
select is(tests.sqlstate_as('authenticated', format($$select public.mail_rules_reorder(array[%L, %L, %L]::uuid[])$$,
                                                    :'a', :'b', :'c'), tests.claims(:'other_id')),
          '00000', 'another signed-in user is not refused');
select is(pg_temp.names(), 'rule-c rule-a rule-b', 'but changes nothing (RLS)');
select is(tests.sqlstate_as('anon', $$select public.mail_rules_reorder('{}'::uuid[])$$),
          '42501', 'anon cannot call it');

select * from finish();
rollback;
