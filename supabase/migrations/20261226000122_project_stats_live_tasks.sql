-- docs/01-DATA-MODEL.md §4 — deleted tasks no longer count in `project_stats`.
--
-- `project_stats` gives the Agent API its per-project counts: counted here, they are right however many
-- tasks a project has (a list read over PostgREST stops at 1000 rows). The view is
-- older than soft delete (000030) and still counted deleted tasks; they leave every count now,
-- archived_count too.
--
-- Same columns, order and types, so `create or replace` keeps the grants of 000006.

create or replace view public.project_stats
with (security_invoker = on) as
select
  p.id as project_id,
  count(t.id) filter (where t.status not in ('done','cancelled') and t.archived_at is null)     as pending_count,
  count(t.id) filter (where t.is_ai_blocker and t.status not in ('done','cancelled')
                        and t.archived_at is null)                                             as hitl_count,
  count(t.id) filter (where t.status = 'in_progress' and t.assignee_type = 'ai'
                        and t.archived_at is null)                                             as ai_working_count,
  min(t.priority) filter (where t.status not in ('done','cancelled') and t.archived_at is null) as highest_priority,
  min(t.deadline_at) filter (where t.status not in ('done','cancelled')
                               and t.archived_at is null)                                      as nearest_deadline,
  count(t.id) filter (where t.status = 'done' and t.archived_at is null)                       as done_count,
  count(t.id) filter (where t.archived_at is not null)                                         as archived_count
from public.projects p
left join public.tasks t on t.project_id = p.id and t.deleted_at is null
group by p.id;

comment on view public.project_stats is
  'Per-project density/urgency rollup. highest_priority uses enum order urgent < high < medium < low. Every count except archived_count ignores archived tasks (ADR-0008); deleted tasks count nowhere.';
