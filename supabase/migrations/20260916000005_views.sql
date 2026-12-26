-- docs/01-DATA-MODEL.md §4
-- One row per project; drives node size, glow colour, pulse speed and badges.
-- security_invoker = on so the view obeys the caller's RLS instead of the owner's.
create or replace view public.project_stats
with (security_invoker = on) as
select
  p.id as project_id,
  count(t.id) filter (where t.status not in ('done','cancelled'))                    as pending_count,
  count(t.id) filter (where t.is_ai_blocker and t.status not in ('done','cancelled')) as hitl_count,
  count(t.id) filter (where t.status = 'in_progress' and t.assignee_type = 'ai')     as ai_working_count,
  min(t.priority) filter (where t.status not in ('done','cancelled'))                 as highest_priority,
  min(t.deadline_at) filter (where t.status not in ('done','cancelled'))              as nearest_deadline,
  count(t.id) filter (where t.status = 'done')                                       as done_count
from public.projects p
left join public.tasks t on t.project_id = p.id
group by p.id;

comment on view public.project_stats is
  'Per-project density/urgency rollup. highest_priority uses enum order urgent < high < medium < low.';
