"use client";

/**
 * Component gallery, without Storybook: this route renders every state. No Supabase/env access, so
 * this route builds and renders with no environment variables configured.
 */
import { useState } from "react";
import { PageContainer, SectionLabel, StatusPill } from "@/components/ui";
import { AssigneeChip } from "@/components/tasks/AssigneeChip";
import { CreatorChip } from "@/components/tasks/CreatorChip";
import { DeadlineBar } from "@/components/tasks/DeadlineBar";
import { HitlBadge } from "@/components/tasks/HitlBadge";
import { PriorityDot } from "@/components/tasks/PriorityDot";
import { TaskItem } from "@/components/tasks/TaskItem";
import { taskFixtures } from "@/lib/tasks/fixtures";
import type { TaskRow } from "@/lib/tasks/sort";

import { KitGallery } from "./KitGallery";

const PRIORITIES: TaskRow["priority"][] = ["urgent", "high", "medium", "low"];
const STATUSES: TaskRow["status"][] = [
  "inbox",
  "todo",
  "in_progress",
  "blocked",
  "review",
  "done",
  "cancelled",
];
const ASSIGNEE_TYPES: TaskRow["assignee_type"][] = ["human", "ai", "guest", "admin", "unassigned"];

const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CREATED = new Date(NOW - 10 * DAY).toISOString();

const DEADLINE_STATES: { label: string; deadlineAt: string | null }[] = [
  { label: "overdue", deadlineAt: new Date(NOW - 5 * HOUR).toISOString() },
  { label: "54 d overdue", deadlineAt: new Date(NOW - 1305 * HOUR).toISOString() },
  { label: "today", deadlineAt: new Date(NOW + 3 * HOUR).toISOString() },
  { label: "soon", deadlineAt: new Date(NOW + 2 * DAY).toISOString() },
  { label: "later", deadlineAt: new Date(NOW + 15 * DAY).toISOString() },
  { label: "no deadline", deadlineAt: null },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>{title}</SectionLabel>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

export default function ComponentsGalleryPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  return (
    <PageContainer as="main" className="bg-bg">
      <header className="flex flex-col gap-1">
        <h1 className="text-text text-2xl font-semibold">Component gallery</h1>
        <p className="text-text-muted text-sm">
          Every state of every component of <code>src/components/tasks</code>, from{" "}
          <code>src/lib/tasks/fixtures</code>, and the kit (<code>src/components/ui</code>,{" "}
          <code>@/lib/format</code>; docs/03 §8).
        </p>
        {/* The agent workspace's surfaces, each on its own gallery page. */}
        <nav aria-label="More galleries" className="flex flex-wrap gap-3 pt-2 text-sm">
          <a className="text-teal underline underline-offset-2" href="#kit">
            Kit
          </a>
          <a className="text-teal underline underline-offset-2" href="/dev/components/project-card">
            Project card (phase, tasks, reports)
          </a>
          <a className="text-teal underline underline-offset-2" href="/dev/components/sentinela">
            Sentinel
          </a>
        </nav>
      </header>

      {/* The shared kit the wave builds on. */}
      <section id="kit" aria-labelledby="kit-title" className="flex flex-col gap-6">
        <h2 id="kit-title" className="text-text text-base font-semibold">
          Kit (ADR-0022)
        </h2>
        <KitGallery />
      </section>

      <h2 className="text-text text-base font-semibold">Task components</h2>

      <Section title="Every priority (PriorityDot)">
        <div className="flex items-center gap-6">
          {PRIORITIES.map((priority) => (
            <div key={priority} className="flex items-center gap-2">
              <PriorityDot priority={priority} />
              <span className="text-text-muted text-xs">{priority}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Both variants (HitlBadge)">
        <div className="flex items-center gap-4">
          <HitlBadge variant="hitl" />
          <HitlBadge variant="blocker" />
        </div>
      </Section>

      <Section title="Every kind of assignee (AssigneeChip)">
        <div className="flex flex-wrap items-center gap-3">
          {ASSIGNEE_TYPES.map((assigneeType) => (
            <AssigneeChip key={assigneeType} assigneeType={assigneeType} />
          ))}
          <AssigneeChip assigneeType="ai" name="dev" />
        </div>
      </Section>

      <Section title="Who created the task (CreatorChip)">
        <div className="flex flex-wrap items-center gap-3">
          <CreatorChip task={{ origin: "ui", source: null }} />
          <CreatorChip task={{ origin: "mcp", source: "agent:builder-1" }} />
          <CreatorChip task={{ origin: "webhook", source: "atlas" }} />
          <CreatorChip task={{ origin: "share", source: null }} />
          <CreatorChip task={{ origin: "webhook", source: "n8n" }} />
        </div>
      </Section>

      <Section title="Every status (StatusPill)">
        <div className="flex flex-wrap items-center gap-3">
          {STATUSES.map((status) => (
            <StatusPill key={status} kind="task" status={status} />
          ))}
        </div>
      </Section>

      <Section title="Every deadline state (DeadlineBar)">
        <div className="flex flex-col gap-2">
          {DEADLINE_STATES.map(({ label, deadlineAt }) => (
            <div key={label} className="flex items-center gap-3">
              <span className="text-text-muted w-16 shrink-0 text-xs">{label}</span>
              <div className="w-64">
                <DeadlineBar createdAt={CREATED} deadlineAt={deadlineAt} now={new Date(NOW)} />
                {/* No deadline renders nothing at all (docs/03 §4). */}
                {deadlineAt === null ? (
                  <span className="text-text-muted text-xs">(nothing is drawn)</span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Compact row, every example (TaskItem)">
        <div className="flex flex-col gap-1.5">
          {taskFixtures.map((task) => (
            <TaskItem
              key={task.id}
              task={task}
              variant="compact"
              onSelect={(t) => setSelectedId(t.id)}
              now={new Date(NOW)}
            />
          ))}
        </div>
      </Section>

      <Section title="Full row, every example (TaskItem)">
        <div className="flex flex-col gap-2">
          {taskFixtures.map((task) => (
            <TaskItem
              key={task.id}
              task={task}
              variant="full"
              onSelect={(t) => setSelectedId(t.id)}
              now={new Date(NOW)}
            />
          ))}
        </div>
      </Section>

      <Section title="Row without a click (TaskItem without onSelect)">
        {taskFixtures[0] ? <TaskItem task={taskFixtures[0]} now={new Date(NOW)} /> : null}
      </Section>

      <p className="text-text-muted text-xs" role="status">
        {selectedId ? `Selected: ${selectedId}` : "Click a row to select it."}
      </p>
    </PageContainer>
  );
}
