"use client";

/**
 * The project card's new parts in the component gallery (`/dev/components/project-card`):
 * the phase card (chip, flow track, "onde estamos / próximo", history, the change form), the one
 * task list with "from the owner / from builder-1 / from Atlas" and its creator filter, and the Reports tab
 * with versions. Laid out like the desktop dashboard (38/62 columns) and stacked on a phone.
 * Fixture data and stub actions only.
 */
import { useState } from "react";
import { PageContainer } from "@/components/ui";
import { MARKDOWN_SCOPE } from "@/components/tasks/markdown-scope";

import { PhaseCard } from "@/components/projects/PhaseCard";
import { PhaseChip, PhaseTrack } from "@/components/projects/PhaseChip";
import { ReportsTab } from "@/components/reports/ReportsTab";
import {
  FIXTURE_AGENTS,
  FIXTURE_NOW,
  fixtureLoadReport,
  fixtureLoadReports,
} from "@/components/sentinel/fixtures";
import { TaskList } from "@/components/slide-over/TaskList";
import type { AgentOption, TaskActions } from "@/components/slide-over/types";
import { SECTION_TITLE } from "@/components/slide-over/controls";
import { CreatorChip } from "@/components/tasks/CreatorChip";
import { PHASE_OPTIONS } from "@/lib/projects/phase";
import { makeTask, projectId, taskId } from "@/lib/data/fixtures";
import type { PhaseHistory } from "@/lib/contracts/report";

const PROJECT = projectId(1);
const at = (minutes: number): string =>
  new Date(Date.parse(FIXTURE_NOW) + minutes * 60_000).toISOString();

const AGENTS: AgentOption[] = FIXTURE_AGENTS.map((a) => ({
  id: a.id,
  name: a.name,
  slug: a.slug,
  kind: "ai",
}));

const TASKS = [
  makeTask({
    id: taskId(1),
    project_id: PROJECT,
    title: "Review the Sentinel page at 390 px",
    origin: "ui",
    priority: "high",
    status: "todo",
  }),
  makeTask({
    id: taskId(2),
    project_id: PROJECT,
    title: "Fix the contrast of the meters",
    origin: "mcp",
    source: "agent:builder-1",
    status: "in_progress",
    assignee_type: "ai",
  }),
  makeTask({
    id: taskId(3),
    project_id: PROJECT,
    title: "Remember: install the gateway after the 18th",
    origin: "webhook",
    source: "atlas",
    priority: "medium",
  }),
  makeTask({
    id: taskId(4),
    project_id: PROJECT,
    title: "Photos of the facade for the website",
    origin: "share",
    priority: "low",
  }),
  makeTask({
    id: taskId(5),
    project_id: PROJECT,
    title: "Weekly backup failed (n8n)",
    origin: "webhook",
    source: "n8n",
    priority: "high",
  }),
  makeTask({
    id: taskId(6),
    project_id: PROJECT,
    parent_task_id: taskId(1),
    title: "Measure the width of the cards",
    origin: "mcp",
    source: "agent:reviewer-sonnet",
  }),
  makeTask({
    id: taskId(7),
    project_id: PROJECT,
    title: "First review report",
    origin: "mcp",
    source: "agent:reviewer-sonnet",
    status: "done",
  }),
];

const HISTORY: PhaseHistory[] = [
  {
    id: 3,
    project_id: PROJECT,
    from_phase: "build",
    to_phase: "review",
    note: "First part done; reviewing security before the merge.",
    evidence_url: "https://github.com/example/torrelume/pull/20",
    actor: "agent:reviewer-sonnet",
    mandate_id: null,
    changed_at: at(-90),
  },
  {
    id: 2,
    project_id: PROJECT,
    from_phase: "discovery",
    to_phase: "build",
    note: "ADR-0021 accepted.",
    evidence_url: null,
    actor: "owner",
    mandate_id: null,
    changed_at: at(-3 * 24 * 60),
  },
];

const NO_OP: TaskActions = {
  update: () => undefined,
  setStatus: () => undefined,
  remove: () => undefined,
  addSubtask: () => undefined,
};

export default function ProjectCardGalleryPage() {
  const [tab, setTab] = useState<"tasks" | "reports">("tasks");
  const [selected, setSelected] = useState<string | null>(null);

  return (
    // The gallery renders reports (markdown) like the panel: inside the admin scope.
    <PageContainer as="main" className={`bg-bg ${MARKDOWN_SCOPE}`}>
      <header className="flex flex-col gap-1">
        <h1 className="text-text text-2xl font-semibold">Project card: phase, tasks and reports</h1>
        <p className="text-text-muted text-sm">Sample data; the actions write nothing.</p>
        {/* The route itself is an id: mono is right for it (ADR-0022 D2). */}
        <p className="text-text-muted font-mono text-xs">/dev/components/project-card</p>
      </header>

      <section className="space-y-2">
        <h2 className={SECTION_TITLE}>Every phase (PhaseChip, PhaseTrack)</h2>
        <div className="flex flex-col gap-2">
          {PHASE_OPTIONS.map((phase) => (
            <div key={phase} className="flex items-center gap-3">
              <PhaseChip phase={phase} />
              <PhaseTrack phase={phase} />
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className={SECTION_TITLE}>Every creator (CreatorChip)</h2>
        <div className="flex flex-wrap gap-2">
          {TASKS.slice(0, 5).map((task) => (
            <CreatorChip key={task.id} task={task} />
          ))}
          <CreatorChip task={{ origin: "seed", source: null }} />
        </div>
      </section>

      <div className="glass grid gap-6 rounded-[var(--radius-panel)] p-4 md:grid-cols-[38%_minmax(0,1fr)] md:p-6">
        <div className="min-w-0">
          <PhaseCard
            projectId={PROJECT}
            phase="review"
            phaseNote="Sentinel page in review; next: install the gateway and load the prices."
            phaseUpdatedAt={at(-90)}
            phaseUpdatedBy="agent:reviewer-sonnet"
            onSave={async (input) => ({
              ok: true,
              state: {
                phase: input.phase as "review",
                phase_note: input.note || null,
                phase_updated_at: FIXTURE_NOW,
                phase_updated_by: "owner",
              },
            })}
            loadHistory={async () => ({ ok: true, history: HISTORY })}
          />
        </div>
        <div className="min-w-0 space-y-3">
          <div
            role="tablist"
            aria-label="Project work"
            className="border-border flex items-center gap-1 border-b"
          >
            {(
              [
                ["tasks", `Tasks (${TASKS.length})`],
                ["reports", "Reports"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`${SECTION_TITLE} control-sm -mb-px inline-flex items-center border-b-2 px-2 ${tab === key ? "border-teal text-teal" : "border-transparent"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "tasks" ? (
            <TaskList
              tasks={TASKS}
              agents={AGENTS}
              actions={NO_OP}
              selectedTaskId={selected}
              onSelectTask={setSelected}
            />
          ) : (
            <ReportsTab
              projectId={PROJECT}
              agents={AGENTS}
              taskTitles={new Map(TASKS.map((task) => [task.id, task.title]))}
              onOpenTask={(id) => {
                setTab("tasks");
                setSelected(id);
              }}
              loadReports={fixtureLoadReports}
              loadReport={fixtureLoadReport}
            />
          )}
        </div>
      </div>
    </PageContainer>
  );
}
