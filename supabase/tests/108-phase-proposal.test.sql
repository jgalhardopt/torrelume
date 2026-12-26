-- 104 (ADR-0027 D7) — `proposal` sits between discovery and build, and moving a project
-- into it leaves the usual phase history row.
begin;
set local search_path = tests, public, extensions;
select plan(3);

select tests.make_project('test-proposal') as proj \gset

select is(enum_range(null::public.project_phase)::text,
          '{idea,discovery,proposal,build,review,launch,maintain,paused}',
          'project_phase: proposal between discovery and build');
update public.projects set phase = 'proposal' where id = :'proj';
select is((select phase::text from public.projects where id = :'proj'), 'proposal', 'a project can be a proposal');
select is((select to_phase::text from public.project_phase_history where project_id = :'proj'
            order by changed_at desc limit 1), 'proposal', 'the move is in the phase history');

select * from finish();
rollback;
