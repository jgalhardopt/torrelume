"use client";

/**
 * ADR-0021 D6 — the project card's "Relatórios" tab.
 *
 * Reports replace the per-session HTML artifacts that went stale: an agent attaches
 * markdown through MCP (`report_attach`), the owner can too, and torrelume renders it — so what you read here
 * is exactly what was recorded, version by version.
 *
 *   - one row per report series, showing its current version (title, `vN`, when, who, the task);
 *   - opening a row renders that version with the safe markdown renderer (`src/lib/markdown`:
 *     React elements only, never raw HTML; a `<script>` in a report is shown as text);
 *   - a version switcher: every version of the series, the current one marked `atual`, the older
 *     ones `substituída`;
 *   - "abrir tarefa" when the report belongs to a task (the panel switches to that task).
 *
 * Bodies (≤ 200 000 characters) are fetched one version at a time, when opened, and kept for the
 * life of the tab.
 *
 * ADR-0022: this renders inside the panel's left column (the old
 * "Tarefas | Relatórios" tabs are gone), so the series are rows divided by a rule, not cards; the
 * versions are kit `Chip`s; dates read `13 nov, 13:05`; loading, empty and error are the kit's
 * three states.
 */
import { ownerLabel } from "@/i18n/config";
import { tr } from "@/i18n/work";
import { useViewer } from "@/components/people/viewer-context";
import { announceFiled, onFiled } from "@/lib/money/filed";
import { useCallback, useEffect, useState } from "react";

import {
  fileReport,
  getReport,
  listProjectReports,
  type GetReportResult,
  type ListReportsResult,
  type ReportMeta,
} from "@/actions/reports";
import type { AgentOption } from "@/components/slide-over/types";
import { BUTTON, BUTTON_QUIET, Chip, cx, ErrorState, MetaGroup, Skeleton } from "@/components/ui";
import { formatDateTime, formatDateTimeShort } from "@/lib/format";
import type { Report } from "@/lib/contracts/report";
import { Markdown } from "@/lib/markdown";
import { groupReportSeries, isSuperseded, type ReportSeries } from "@/lib/reports/series";
import { safeAction } from "@/lib/safe-action";

export interface ReportsTabProps {
  projectId: string;
  agents: readonly AgentOption[];
  /** Task titles of this project (from the live snapshot), for the "abrir tarefa" link. */
  taskTitles?: ReadonlyMap<string, string>;
  onOpenTask?: (taskId: string) => void;
  /** Injected for the gallery and tests; the real Server Actions by default. */
  loadReports?: typeof listProjectReports;
  loadReport?: typeof getReport;
  /** The reports filed under Money, instead of the project's documents (ADR-0032 D5). */
  readonly money?: boolean;
}

type ListState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly reports: readonly ReportMeta[];
      readonly truncated: boolean;
    };

function authorOf(
  report: ReportMeta,
  agents: readonly AgentOption[],
): { label: string; agent: boolean } {
  if (report.author_kind === "owner") return { label: ownerLabel(), agent: false };
  const agent = agents.find((candidate) => candidate.id === report.author_agent_id);
  return { label: agent?.slug ?? tr("agent"), agent: true };
}

export function ReportsTab({
  projectId,
  agents,
  taskTitles,
  onOpenTask,
  loadReports = listProjectReports,
  loadReport = getReport,
  money = false,
}: ReportsTabProps) {
  const viewer = useViewer();
  // Only the owner files a report, once there is somebody to keep the amounts from.
  const mayFile = viewer.role === "owner" && (money || Object.keys(viewer.names ?? {}).length > 0);
  const [filing, setFiling] = useState<string | null>(null);
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [openSeries, setOpenSeries] = useState<string | null>(null);
  /** The version shown per open series (default: its current one). */
  const [versionFor, setVersionFor] = useState<Readonly<Record<string, string>>>({});
  const [bodies, setBodies] = useState<Readonly<Record<string, Report>>>({});
  const [bodyError, setBodyError] = useState<Readonly<Record<string, string>>>({});

  const refresh = useCallback(() => {
    void safeAction<ListReportsResult>(() => loadReports(projectId)).then((result) => {
      if (result.ok)
        setList({ status: "ready", reports: result.reports, truncated: result.truncated });
      else setList({ status: "error", message: result.error.message });
    });
  }, [loadReports, projectId]);

  useEffect(() => {
    refresh();
    return onFiled(refresh);
  }, [refresh]);

  const file = (reportId: string): void => {
    setFiling(reportId);
    void safeAction(() => fileReport(reportId, !money)).then((result) => {
      setFiling(null);
      if (result.ok) announceFiled();
      else setBodyError((current) => ({ ...current, [reportId]: result.error.message }));
    });
  };

  const fetchBody = useCallback(
    (reportId: string) => {
      if (bodies[reportId] !== undefined) return;
      void safeAction<GetReportResult>(() => loadReport(projectId, reportId)).then((result) => {
        if (result.ok) setBodies((current) => ({ ...current, [reportId]: result.report }));
        else setBodyError((current) => ({ ...current, [reportId]: result.error.message }));
      });
    },
    [bodies, loadReport, projectId],
  );

  if (list.status === "loading") {
    return (
      <div data-testid="reports-loading">
        <Skeleton variant="table-rows" rows={2} columns={2} label={tr("Loading the reports")} />
      </div>
    );
  }
  if (list.status === "error") {
    return (
      <ErrorState
        title={tr("Could not read the reports.")}
        description={list.message}
        action={
          <button
            type="button"
            className={BUTTON}
            onClick={() => {
              setList({ status: "loading" });
              refresh();
            }}
          >
            {tr("Try again")}
          </button>
        }
      />
    );
  }

  const series = groupReportSeries(
    list.reports.filter((report) => (report.is_money ?? false) === money),
  );
  if (series.length === 0) {
    if (money) return null;
    return (
      // The empty state, left-aligned in the identity column (the kit's `EmptyState` centres it
      // for a region that stands alone; this one is one section among several).
      <div data-testid="reports-empty" data-state="empty" className="space-y-1">
        <p className="text-text text-sm font-medium">{tr("No reports in this project yet")}</p>
        <p className="text-text-muted text-sm">
          {tr("Agents add them in markdown with")}{" "}
          <code className="font-mono text-xs">report_attach</code>{" "}
          {tr("(MCP); they show up here, version by version.")}
        </p>
      </div>
    );
  }

  const now = new Date();

  const openOne = (entry: ReportSeries<ReportMeta>): void => {
    if (openSeries === entry.seriesId) {
      setOpenSeries(null);
      return;
    }
    setOpenSeries(entry.seriesId);
    fetchBody(versionFor[entry.seriesId] ?? entry.latest.id);
  };

  return (
    <div className="space-y-2" data-testid="reports-tab">
      <ul className="divide-border/70 divide-y">
        {series.map((entry) => {
          const open = openSeries === entry.seriesId;
          const shownId = versionFor[entry.seriesId] ?? entry.latest.id;
          const shown = entry.versions.find((version) => version.id === shownId) ?? entry.latest;
          const author = authorOf(entry.latest, agents);
          const body = bodies[shown.id];
          const taskId = shown.task_id;
          return (
            <li key={entry.seriesId} data-testid="report-series">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => openOne(entry)}
                className="focus-visible:ring-teal hover:bg-surface flex w-full min-w-0 items-start gap-2 rounded-control px-2 py-3 text-left outline-none focus-visible:ring-2"
              >
                <span aria-hidden="true" className="text-text-muted mt-0.5 shrink-0 text-xs">
                  {open ? "▾" : "▸"}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-text w-full text-sm font-medium wrap-anywhere">
                    {entry.latest.title}
                  </span>
                  <MetaGroup as="span" className="text-xs">
                    <span className="text-text font-mono tabular-nums">
                      v{entry.latest.version}
                    </span>
                    {entry.versions.length > 1 ? (
                      <span className="tabular-nums">
                        {tr("{count} versions", { count: entry.versions.length })}
                      </span>
                    ) : null}
                    {/* An agent author is named, not painted (orange means an agent at work). */}
                    <span className="text-text">
                      {author.agent ? tr("Agent {label}", { label: author.label }) : author.label}
                    </span>
                    <time
                      dateTime={entry.latest.created_at}
                      title={formatDateTime(entry.latest.created_at)}
                      className="tabular-nums"
                    >
                      {formatDateTimeShort(entry.latest.created_at, now)}
                    </time>
                    {entry.latest.task_id !== null ? <span>{tr("from a task")}</span> : null}
                  </MetaGroup>
                </span>
              </button>

              {open ? (
                <div className="space-y-3 px-2 pb-4" data-testid="report-view">
                  {mayFile ? (
                    <button
                      type="button"
                      className={cx(BUTTON_QUIET, "control-sm -ml-3")}
                      disabled={filing !== null}
                      title={
                        money
                          ? tr("Everybody with Documents will read it")
                          : tr("Only people with Money will read it")
                      }
                      onClick={() => file(shown.id)}
                    >
                      {money ? tr("Move to Documents") : tr("File under Money")}
                    </button>
                  ) : null}
                  {entry.versions.length > 1 ? (
                    <div
                      role="group"
                      aria-label={tr("Versions")}
                      className="flex flex-wrap items-center gap-2"
                      data-testid="report-versions"
                    >
                      {entry.versions.map((version) => {
                        const old = isSuperseded(version, entry);
                        const active = version.id === shown.id;
                        return (
                          <Chip
                            key={version.id}
                            selected={active}
                            data-superseded={old ? "1" : undefined}
                            onClick={() => {
                              setVersionFor((current) => ({
                                ...current,
                                [entry.seriesId]: version.id,
                              }));
                              fetchBody(version.id);
                            }}
                          >
                            <span className="font-mono">v{version.version}</span>{" "}
                            <span className={cx(old && "line-through decoration-1")}>
                              {old ? tr("superseded") : tr("current")}
                            </span>
                          </Chip>
                        );
                      })}
                    </div>
                  ) : null}

                  {isSuperseded(shown, entry) ? (
                    <p className="text-orange text-sm" data-testid="report-superseded">
                      {tr("Superseded version. The current one is v{version}.", {
                        version: entry.latest.version,
                      })}
                    </p>
                  ) : null}

                  {taskId === null ? null : (
                    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                      <span className="label">{tr("Task")}</span>
                      {onOpenTask ? (
                        <button
                          type="button"
                          onClick={() => onOpenTask(taskId)}
                          className="touch-hit text-teal focus-visible:ring-teal rounded-[2px] text-left underline underline-offset-2 wrap-anywhere outline-none focus-visible:ring-2"
                          data-testid="report-task-link"
                        >
                          {taskTitles?.get(taskId) ?? tr("open task")} ↗
                        </button>
                      ) : (
                        <span className="text-text">{taskTitles?.get(taskId) ?? taskId}</span>
                      )}
                    </p>
                  )}

                  {bodyError[shown.id] !== undefined ? (
                    <p role="alert" className="text-terracotta text-sm">
                      {bodyError[shown.id]}
                    </p>
                  ) : body === undefined ? (
                    <Skeleton lines={4} label={tr("Opening the report")} />
                  ) : (
                    <article aria-label={`${body.title} — v${body.version}`} className="min-w-0">
                      {body.title !== entry.latest.title ? (
                        <h4 className="text-text mb-2 text-sm font-semibold wrap-anywhere">
                          {body.title}
                        </h4>
                      ) : null}
                      <Markdown source={body.body_md} className="wrap-anywhere" />
                    </article>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {list.truncated ? (
        <p className="text-text-muted text-xs">{tr("Shows the 300 most recent versions.")}</p>
      ) : null}
    </div>
  );
}
