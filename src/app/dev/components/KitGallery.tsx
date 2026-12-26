"use client";

/**
 * The kit, every piece and every state, on the /dev/components
 * gallery. Fixed dates so the server render and the hydration agree.
 */
import { useState, type ReactNode } from "react";

import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  Chip,
  EmptyState,
  ErrorState,
  FIELD,
  FIELD_LABEL,
  Kbd,
  MetaGroup,
  MetaText,
  PageHeader,
  SectionLabel,
  Skeleton,
  StatusPill,
} from "@/components/ui";
import {
  STATUS_META,
  formatDate,
  formatDateShort,
  formatDateTime,
  formatDateTimeShort,
  formatDeadline,
  formatMoney,
  formatRelative,
  formatSpan,
  type StatusKind,
} from "@/lib/format";

const NOW = new Date("2026-11-14T10:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const KIND_LABEL: Record<StatusKind, string> = {
  task: "Task",
  approval: "Approval",
  key: "API key",
  mandate: "Mandate",
  agent: "Agent work",
  service: "Service",
  project: "Project",
  share: "Guest link",
  severity: "Severity (Sentinel)",
  verdict: "Veredito (Atlas)",
  invite: "Invite (calendar)",
};

function KitSection({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div>
        <SectionLabel id={id}>{title}</SectionLabel>
        {note ? <p className="text-text-muted mt-1 text-sm">{note}</p> : null}
      </div>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

function Code({ children }: { children: ReactNode }) {
  return <code className="text-text-muted font-mono text-xs">{children}</code>;
}

const SCALE: { cls: string; px: number; use: string }[] = [
  { cls: "text-xs", px: 12, use: "Labels, pills, hints, captions" },
  { cls: "text-data", px: 13, use: "Data rows, metadata, chips" },
  { cls: "text-sm", px: 14, use: "Body text, buttons, fields" },
  { cls: "text-base", px: 16, use: "Panel titles, reading text" },
  { cls: "text-xl", px: 20, use: "Page title on a phone" },
  { cls: "text-2xl", px: 24, use: "Page title from 40rem" },
];

const FILTERS = ["All", "Only mine", "Only agents"] as const;

export function KitGallery() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [hitlOnly, setHitlOnly] = useState(false);

  const deadlines = [-1305 * HOUR, -5 * HOUR, -20 * 60_000, 30 * 60_000, 30 * HOUR, 3 * DAY];

  return (
    <div className="flex flex-col gap-10" data-testid="kit-gallery">
      <KitSection
        id="kit-type"
        title="Type scale"
        note="Six sizes and nothing under 12 px. No text-[Npx]."
      >
        <ul className="flex flex-col gap-2">
          {SCALE.map(({ cls, px, use }) => (
            <li key={cls} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="w-24 shrink-0 font-mono text-xs tabular-nums">
                {cls} {px}
              </span>
              <span className={`text-text ${cls}`}>Open tasks in the project</span>
              <span className="text-text-muted text-xs">{use}</span>
            </li>
          ))}
        </ul>
      </KitSection>

      <KitSection
        id="kit-header"
        title="PageHeader"
        note="Title, optional description, optional actions. No decorative line above."
      >
        <div className="border-border rounded-panel border border-dashed p-4">
          <PageHeader
            title="Activity"
            description="What changed on the board, newest first."
            actions={
              <>
                <a href="#kit-header" className={BUTTON}>
                  Analytics
                </a>
                <button type="button" className={BUTTON_PRIMARY} aria-keyshortcuts="n">
                  New task <Kbd>n</Kbd>
                </button>
              </>
            }
          />
        </div>
      </KitSection>

      <KitSection
        id="kit-labels"
        title="Labels: SectionLabel, label, FIELD_LABEL"
        note="Sentence case, sans, 12 px, medium, gray. No spaced capitals, no mono."
      >
        <div className="glass rounded-panel flex flex-col gap-4 p-4">
          <SectionLabel as="h3">Assignees</SectionLabel>
          <table className="w-full max-w-md border-collapse">
            <thead>
              <tr>
                <th className="label py-1 text-left">Assignee</th>
                <th className="label py-1 text-right">Open</th>
                <th className="label py-1 text-right">Done</th>
              </tr>
            </thead>
            <tbody className="text-data">
              <tr className="border-border border-t">
                <td className="py-2">builder-1</td>
                <td className="py-2 text-right font-mono tabular-nums">4</td>
                <td className="py-2 text-right font-mono tabular-nums">12</td>
              </tr>
              <tr className="border-border border-t">
                <td className="py-2">Alex</td>
                <td className="py-2 text-right font-mono tabular-nums">7</td>
                <td className="py-2 text-right font-mono tabular-nums">31</td>
              </tr>
            </tbody>
          </table>
        </div>
      </KitSection>

      <KitSection
        id="kit-pills"
        title="StatusPill: every state"
        note="Pills are for state only. Teal = flowing, orange = waiting for the owner / agent working, terracotta = urgent."
      >
        <div className="flex flex-col gap-3">
          {(Object.keys(STATUS_META) as StatusKind[]).map((kind) => (
            <div key={kind} className="flex flex-wrap items-center gap-2">
              <span className="label w-40 shrink-0">{KIND_LABEL[kind]}</span>
              {Object.keys(STATUS_META[kind]).map((status) => (
                // The table is keyed by kind at runtime; the union type cannot follow the loop.
                <StatusPill key={status} kind={kind as "task"} status={status as "todo"} />
              ))}
            </div>
          ))}
        </div>
      </KitSection>

      <KitSection
        id="kit-meta"
        title="MetaText and MetaGroup"
        note="Creator, assignee, scope, counts: plain text. Space between items, never a middle dot."
      >
        <MetaGroup>
          <MetaText label="from">Alex</MetaText>
          <MetaText label="to">builder-1</MetaText>
          <MetaText label="in">Fennimoor Desk</MetaText>
          <time dateTime={NOW.toISOString()}>{formatDateTimeShort(NOW, NOW)}</time>
          <MetaText mono title="gsk_live_1a2b3c4d">
            gsk_live_1a2b…
          </MetaText>
        </MetaGroup>
        <div className="w-48">
          <MetaText label="from" title="an-agent-with-a-very-long-name-that-does-not-fit">
            an-agent-with-a-very-long-name-that-does-not-fit
          </MetaText>
        </div>
      </KitSection>

      <KitSection
        id="kit-chips"
        title="Chip"
        note="Selected = filled with a check; not selected = outline. A real aria-pressed; with href, aria-current."
      >
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Criador">
          {FILTERS.map((name) => (
            <Chip key={name} selected={filter === name} onClick={() => setFilter(name)}>
              {name}
            </Chip>
          ))}
          <Chip selected={hitlOnly} onClick={() => setHitlOnly((on) => !on)} count={3}>
            HITL
          </Chip>
          <Chip selected={false} disabled>
            Disabled
          </Chip>
        </div>
        <nav aria-label="Window" className="flex flex-wrap items-center gap-2">
          <Chip selected href="/dev/components#kit-chips">
            7 d
          </Chip>
          <Chip selected={false} href="/dev/components#kit-chips">
            30 d
          </Chip>
        </nav>
      </KitSection>

      <KitSection
        id="kit-controls"
        title="Buttons, fields, Kbd"
        note="36 px on desktop (control), 32 px in dense rows (control-sm), 44 px under a finger. The text never wraps."
      >
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BUTTON_PRIMARY} aria-keyshortcuts="n">
            Task <Kbd>n</Kbd>
          </button>
          <button type="button" className={BUTTON}>
            Archive
          </button>
          <button type="button" className={BUTTON_QUIET}>
            Cancel
          </button>
          <button type="button" className={BUTTON_DANGER}>
            Delete for good
          </button>
          <button type="button" className={BUTTON} disabled>
            Unavailable
          </button>
          <span className="text-text-muted text-xs">
            Search <Kbd>⌘K</Kbd>
          </span>
        </div>
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={FIELD_LABEL}>Title</span>
            <input className={FIELD} placeholder="What there is to do" />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Priority</span>
            <select className={FIELD} defaultValue="medium">
              <option value="urgent">Urgent</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
        </div>
        <div className="flex items-center gap-4">
          <label className="touch-hit inline-flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-teal size-4" />
            touch-hit (44 px under a finger, same layout)
          </label>
        </div>
      </KitSection>

      <KitSection
        id="kit-panel"
        title="Surface: panel vs glass"
        note="panel is opaque: nothing behind it competes with the text. glass is for the top bar."
      >
        <div
          className="rounded-panel relative grid gap-4 overflow-hidden p-6 sm:grid-cols-2"
          style={{ background: "var(--gradient-heat)" }}
        >
          <div className="glass rounded-panel p-4">
            <p className="text-text text-sm font-medium">glass</p>
            <p className="text-text-muted text-sm">
              The background shows and competes with the text.
            </p>
          </div>
          <div className="panel rounded-panel p-4">
            <p className="text-text text-sm font-medium">panel</p>
            <p className="text-text-muted text-sm">The background hardly shows. Easy to read.</p>
          </div>
        </div>
      </KitSection>

      <KitSection id="kit-states" title="Four states per region: loading, empty, error, full">
        <div className="grid gap-4 wide:grid-cols-2">
          <div className="panel rounded-panel flex flex-col gap-4 p-4">
            <SectionLabel as="h3">Skeleton</SectionLabel>
            <Skeleton />
            <Skeleton lines={3} />
            <Skeleton variant="block" height="4rem" label="Loading the chart" />
            <Skeleton variant="table-rows" rows={3} columns={4} />
          </div>
          <div className="flex flex-col gap-4">
            <div className="panel rounded-panel p-4">
              <EmptyState
                title="No tasks in this project yet"
                description="Tasks you create here, or that an agent opens, show up in this list."
                action={
                  <button type="button" className={BUTTON_PRIMARY}>
                    New task
                  </button>
                }
              />
            </div>
            <EmptyState
              framed
              title="No activity yet"
              description="Every change to a task shows up here, newest first."
            />
            <ErrorState
              framed
              title="Could not read the activity."
              description="Reload the page. If it continues, check the status in Sentinel."
              action={
                <button type="button" className={BUTTON}>
                  Try again
                </button>
              }
            />
          </div>
        </div>
      </KitSection>

      <KitSection
        id="kit-formats"
        title="Formats (@/lib/format)"
        note="Now is fixed: 14 Nov 2026, 10:00 UTC."
      >
        <table className="w-full max-w-2xl border-collapse">
          <thead>
            <tr>
              <th className="label py-1 text-left">Function</th>
              <th className="label py-1 text-left">Result</th>
            </tr>
          </thead>
          <tbody className="text-data">
            {[
              ["formatDateTime", formatDateTime("2026-11-13T13:05:00Z")],
              ["formatDate", formatDate("2026-11-13T13:05:00Z")],
              ["formatDateTimeShort (this year)", formatDateTimeShort("2026-11-13T13:05:00Z", NOW)],
              ["formatDateShort (another year)", formatDateShort("2025-12-31T12:00:00Z", NOW)],
              ["formatRelative", formatRelative(new Date(NOW.getTime() - 3 * HOUR), NOW)],
              ["formatRelative (≥ 48 h)", formatRelative(new Date(NOW.getTime() - 4 * DAY), NOW)],
              ["formatSpan", formatSpan(54 * DAY + 9 * HOUR)],
              ["formatMoney", formatMoney(1234.5)],
              ["formatMoney (under 1 cent)", formatMoney(0.0023)],
              ["formatMoney (USD)", formatMoney(1.5, "USD")],
              ...deadlines.map(
                (ms) =>
                  [
                    "formatDeadline",
                    formatDeadline(new Date(NOW.getTime() + ms), NOW)?.label ?? "",
                  ] as const,
              ),
              ["formatDeadline (no deadline)", String(formatDeadline(null, NOW))],
            ].map(([name, value], index) => (
              <tr key={`${name}-${index}`} className="border-border border-t">
                <td className="py-1.5 pr-4">
                  <Code>{name}</Code>
                </td>
                <td className="text-text py-1.5 tabular-nums">{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </KitSection>
    </div>
  );
}
