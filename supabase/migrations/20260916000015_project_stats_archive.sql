-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9
--
-- project_stats drives node size, glow colour, pulse speed and badges. Archived tasks are
-- finished work whose files are gone; they must not keep a node glowing or inflate done_count.
--
-- `create or replace view` keeps the existing column list, order and types (and the grants from
-- 000006 and the security_invoker setting), and appends archived_count at the end -- the only
-- change `create or replace` allows. Every existing count gains `t.archived_at is null`;
-- archived_count is the new escape hatch for the archive view.
--
-- The realtime publication (000007: projects, project_edges, tasks, approvals) is unchanged --
-- project_stats is a view and was never in it; the canvas recomputes from the tasks stream.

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
left join public.tasks t on t.project_id = p.id
group by p.id;

comment on view public.project_stats is
  'Per-project density/urgency rollup. highest_priority uses enum order urgent < high < medium < low. Every count except archived_count ignores archived tasks (ADR-0008).';
