import { tr } from "@/i18n/pages";
import Link from "next/link";

import { EmptyState, FOCUS_RING, StatusPill, cx } from "@/components/ui";
import { formatDateTime, formatNumber, formatRelative } from "@/lib/format";
import { CANVAS } from "@/components/shell/nav-items";
import { projectHref, splitProjects, type ProjectSummary } from "@/lib/sala/model";
import type { BlockResult } from "@/lib/sala/queries";

import { BLOCK_BODY, Block, BlockError } from "./Block";

/**
 * A figure cell. Under 40rem the row restacks and each figure carries its own label (the table
 * head is then read by screen readers only), as on Analítica. A zero is "0", muted, never
 * coloured: the same in every column.
 */
function Figure({
  label,
  title,
  value,
  tone,
}: {
  readonly label: string;
  readonly title: string;
  readonly value: number;
  readonly tone?: string;
}) {
  return (
    <td
      title={title}
      className={cx(
        "py-2 pl-3 text-right font-mono whitespace-nowrap tabular-nums max-sm:p-0 max-sm:text-left",
        value > 0 && tone !== undefined ? tone : value === 0 ? "text-text-muted" : "text-text",
      )}
    >
      <span className="label mr-1.5 font-sans sm:hidden">{label}</span>
      {formatNumber(value)}
    </td>
  );
}

function ProjectRow({ row, now }: { readonly row: ProjectSummary; readonly now: string }) {
  return (
    <tr
      data-testid="sala-project-row"
      data-stalled={row.stalled ? "true" : undefined}
      className="border-border border-t max-sm:flex max-sm:w-full max-sm:flex-wrap max-sm:items-center max-sm:gap-x-4 max-sm:gap-y-1 max-sm:py-2 max-sm:first:border-t-0"
    >
      <th
        scope="row"
        className="py-1 text-left font-normal max-sm:min-w-0 max-sm:basis-full max-sm:py-0 sm:w-full sm:max-w-0"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Link
            href={projectHref(row.id)}
            title={row.name}
            className={cx(
              "control-sm text-text hover:text-teal inline-flex min-w-0 items-center rounded-control",
              FOCUS_RING,
            )}
          >
            <span className="truncate">{row.name}</span>
          </Link>
          {row.stalled ? (
            <StatusPill
              kind="severity"
              status="alert"
              label={tr("Stalled")}
              title={tr("Open tasks and nothing done for 7 days or more")}
            />
          ) : null}
        </span>
      </th>
      <Figure label={tr("Open")} title={tr("Open tasks")} value={row.open} />
      <Figure
        label={tr("Waiting")}
        title={tr("Requests waiting for you")}
        value={row.waiting}
        tone="text-orange"
      />
      <Figure label={tr("Agents")} title={tr("Tasks with an agent working")} value={row.agents} />
      <td className="text-text-muted py-2 pl-3 text-right whitespace-nowrap max-sm:p-0 max-sm:text-left">
        <span className="label mr-1.5 sm:hidden">{tr("Activity")}</span>
        {row.lastActivityAt === null ? (
          "—"
        ) : (
          <time dateTime={row.lastActivityAt} title={formatDateTime(row.lastActivityAt)}>
            {formatRelative(row.lastActivityAt, now)}
          </time>
        )}
      </td>
    </tr>
  );
}

/** "3 projetos sem tarefas abertas", a link to the canvas where they all are. */
function IdleLine({ count, ruled }: { readonly count: number; readonly ruled: boolean }) {
  return (
    <p className={cx("py-2", ruled && "border-border border-t")} data-testid="sala-projects-idle">
      <Link
        href={CANVAS.href}
        className={cx(
          "control-sm text-text-muted hover:text-teal text-data inline-flex items-center rounded-control whitespace-nowrap",
          FOCUS_RING,
        )}
      >
        {count === 1
          ? tr("1 project with no open tasks")
          : tr("{count} projects with no open tasks", { count })}
      </Link>
    </p>
  );
}

/**
 * Projetos: one row per active project with its open tasks, what waits on the owner, what
 * agents are working on and the last activity; "Parado" when tasks are open and nothing has
 * happened for 7 days. Waiting on the owner first, then parado, then the most recent activity. The
 * name opens the project's panel over the list.
 *
 * Only the projects with something open get a row; the rest were rows of zeros and "—",
 * and are now one quiet line under the table, a link to the canvas.
 */
export function ProjectsBlock({
  result,
  now,
}: {
  readonly result: BlockResult<readonly ProjectSummary[]>;
  readonly now: string;
}) {
  return (
    <Block id="projects" title={tr("Projects")}>
      <div className={cx(BLOCK_BODY, "px-4")}>
        {!result.ok ? (
          <BlockError what={tr("the projects")} testId="sala-projects-error" />
        ) : result.data.length === 0 ? (
          <EmptyState
            data-testid="sala-projects-empty"
            className="py-6"
            title={tr("No active projects yet")}
            description={tr("Projects you create from the New menu, at the top, show up here.")}
          />
        ) : (
          <ProjectsTable rows={result.data} now={now} />
        )}
      </div>
    </Block>
  );
}

function ProjectsTable({
  rows,
  now,
}: {
  readonly rows: readonly ProjectSummary[];
  readonly now: string;
}) {
  const { busy, idle } = splitProjects(rows);
  if (busy.length === 0) {
    return (
      <>
        <EmptyState
          data-testid="sala-projects-empty"
          className="py-6"
          title={tr("No project has open tasks")}
          description={tr("A project shows up here when it has an open task or a request for you.")}
        />
        <IdleLine count={idle} ruled />
      </>
    );
  }
  return (
    <>
      {/* Under 40rem the table is a stack of blocks: a table keeps its content's width, so a
          long name would push the row past the panel instead of truncating. */}
      <table
        className="text-data w-full border-collapse max-sm:block"
        data-testid="sala-projects-table"
      >
        <thead className="max-sm:sr-only">
          <tr>
            <th scope="col" className="label py-2.5 text-left font-medium">
              {tr("Project")}
            </th>
            <th scope="col" className="label py-2.5 pl-3 text-right font-medium">
              {tr("Open")}
            </th>
            <th scope="col" className="label py-2.5 pl-3 text-right font-medium">
              {tr("Waiting")}
            </th>
            <th scope="col" className="label py-2.5 pl-3 text-right font-medium">
              {tr("Agents")}
            </th>
            <th scope="col" className="label py-2.5 pl-3 text-right font-medium">
              {tr("Activity")}
            </th>
          </tr>
        </thead>
        <tbody className="max-sm:block">
          {busy.map((row) => (
            <ProjectRow key={row.id} row={row} now={now} />
          ))}
        </tbody>
      </table>
      {idle > 0 ? <IdleLine count={idle} ruled /> : null}
    </>
  );
}
