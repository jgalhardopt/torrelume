"use client";

/**
 * The Master List (docs/03-DESIGN-SYSTEM.md §5).
 *
 * One TanStack Table v9 instance over the same live `GraphSnapshot` the canvas renders, joined
 * with the project name and the assignee name the columns need.
 *
 * Sorting is *not* a table feature here. The contract (docs/02, docs/03 §5) is a single
 * composite order — HITL desc, priority asc, deadline asc, created_at asc — that already exists
 * as `sortByAbsoluteUrgency` and is what the agent API promises. Re-expressing it as per-column sort functions would give two implementations of
 * one frozen rule, so the rows are pre-sorted and the table renders them in that order.
 * User-selectable display orders sit on top (`?sort=`, toolbar select): the same
 * pre-sort path, one `sortTasks(mode)` call, and the default stays the contract order.
 *
 * Filter state lives in the URL (`./filters`), which makes a filtered list shareable and lets
 * `?view=list&hitl=1` be the link Atlas sends.
 *
 * `?archived=1` is the one filter that is not a filter: the live snapshot excludes
 * archived tasks by construction (`src/lib/data/loaders.ts`), so the archive is *fetched*, once,
 * with the `listArchivedTasks` Server Action, and rendered through the same columns. Archived
 * rows carry an `ArchiveBadge`, offer "Restaurar", and are not selectable — a guest link over a
 * task whose files have already been deleted would share an empty shell.
 *
 * Rendering budget: 300 rows must scroll without jank, so nothing per-row is recreated per
 * render — the column defs are module constants, the row component is memoised, and the two
 * things that do change often (the clock and the selection) are delivered through contexts read
 * *inside* the cells. A minute tick or a checkbox click therefore re-renders those cells only,
 * never the 300 rows around them.
 *
 * The columns hold at every width (the tiers
 * are in `master-list.css`), rows are 13 px with the status as their only pill (kit
 * `StatusPill`) and creator / assignee as plain `MetaText`, the filters move behind a sheet below
 * 60rem (`Toolbar`, `FilterSheet`), and the region has its four states: rows, a skeleton while
 * the archive loads, an empty state that says how the first task gets here, and an error with a
 * retry.
 */
import { ownerLabel } from "@/i18n/config";
import { tr } from "@/i18n/work";
import { ClosedPart } from "@/components/people/ClosedPart";
import { useViewer } from "@/components/people/viewer-context";
import { accessTo, mayChangeTask } from "@/lib/people/viewer";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import { homeUrl, replaceUrl } from "@/lib/url/replace-url";
import {
  createColumnHelper,
  flexRender,
  tableFeatures,
  useTable,
  type Row,
} from "@tanstack/react-table";
import { listArchivedTasks, purgeArchiveNow, unarchiveTask } from "@/actions/archive";
import { useCanvasClockSource } from "@/components/canvas/clock";
import { ShareButton } from "@/components/share";
import type { AgentOption } from "@/components/slide-over";
import { TagChip } from "@/components/tags/TagChip";
import { CompleteToggle, DeadlineBar, HitlBadge, PriorityDot } from "@/components/tasks";
import { ArchiveBadge } from "@/components/tasks/ArchiveBadge";
import { ROW_BOX_HIT } from "@/components/tasks/hit-area";
import {
  BUTTON,
  BUTTON_PRIMARY,
  EmptyState,
  ErrorState,
  FOCUS_RING,
  MetaText,
  Skeleton,
  StatusPill,
  cx,
} from "@/components/ui";
import type { GraphSnapshot } from "@/lib/data/types";
import { ASSIGNEE_TYPE_LABEL, formatDateTime, formatRelative } from "@/lib/format";
import { CREATOR_KIND_LABEL, taskCreator } from "@/lib/tasks/creator";
import type { TaskRow } from "@/lib/tasks/sort";
import { sortTasks } from "@/lib/tasks/sort";
import { safeAction } from "@/lib/safe-action";
import {
  applyFilters,
  clearedFilters,
  isFiltered,
  matchesFilters,
  parseFilters,
  tagsByProject,
  boardsByProject,
  type MasterListFilters,
  type MasterRow,
} from "./filters";
import { BulkActions } from "@/components/tasks/BulkActions";
import "./master-list.css";
import { SelectionBar, Toolbar } from "./Toolbar";

const PROJECT_PARAM = "project";
const TASK_PARAM = "task";
const INBOX_LABEL = tr("No project");

/** Typing in the list search waits this long after the last key before the filter is applied. */
const QUERY_DEBOUNCE_MS = 120;

const NO_AGENTS: readonly AgentOption[] = [];
const NO_TASKS: readonly TaskRow[] = [];
const EMPTY_SELECTION: ReadonlySet<string> = new Set<string>();

/** The small in-row and in-banner actions ("Restaurar", "Purgar agora"): 32 px, 12 px. */
const SMALL_ACTION = cx(
  "control-sm inline-flex shrink-0 items-center rounded-control border px-2.5 text-xs whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50",
  FOCUS_RING,
);

/* -------------------------------------------------------------------------- */
/* contexts read from inside the cells                                         */
/* -------------------------------------------------------------------------- */

/** Epoch ms, or `null` before mount — same contract as the canvas clock. */
const NowContext = createContext<number | null>(null);

type SelectionApi = {
  readonly selected: ReadonlySet<string>;
  readonly toggle: (taskId: string) => void;
  readonly toggleAll: () => void;
  readonly allSelected: boolean;
  readonly someSelected: boolean;
};

const SelectionContext = createContext<SelectionApi | null>(null);

function useSelection(): SelectionApi {
  const api = useContext(SelectionContext);
  if (api === null) throw new Error("master list: selection context is missing");
  return api;
}

/** "Restaurar", delivered through a context so the memoised rows never re-render. */
type ArchiveApi = {
  readonly restore: (taskId: string) => void;
  readonly restoringId: string | null;
};

const ArchiveContext = createContext<ArchiveApi | null>(null);

/* -------------------------------------------------------------------------- */
/* cells                                                                       */
/* -------------------------------------------------------------------------- */

const CHECKBOX = "accent-teal size-4 cursor-pointer";
/**
 * The square select box and the round complete circle keep their painted size; the
 * `<label>` around each is the hit area: a 24 px box in the layout, so the row does not grow,
 * with an invisible 32 px target around it with a mouse and 44 px under a finger
 * (`ROW_BOX_HIT`).
 */
const BOX_TARGET = cx("inline-flex size-6 cursor-pointer items-center justify-center", ROW_BOX_HIT);

function SelectAllCell() {
  const { toggleAll, allSelected, someSelected } = useSelection();
  const ref = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (ref.current !== null) ref.current.indeterminate = someSelected && !allSelected;
  }, [allSelected, someSelected]);

  return (
    <label className={BOX_TARGET} title={tr("Select for bulk actions")}>
      <input
        ref={ref}
        type="checkbox"
        checked={allSelected}
        onChange={toggleAll}
        aria-label={tr("Select all visible tasks")}
        className={CHECKBOX}
      />
    </label>
  );
}

function SelectCell({ task }: { readonly task: TaskRow }) {
  const { selected, toggle } = useSelection();
  const viewer = useViewer();

  // An archived task has no files left to share, so it has no checkbox either.
  if (task.archived_at !== null || !mayChangeTask(viewer, task)) return null;

  return (
    // The row itself opens the slide-over; a click anywhere in the hit area must not do both.
    <label
      className={BOX_TARGET}
      title={tr("Select for bulk actions")}
      onClick={(event) => event.stopPropagation()}
    >
      <input
        type="checkbox"
        checked={selected.has(task.id)}
        onChange={() => toggle(task.id)}
        aria-label={tr("Select {title}", { title: task.title })}
        className={CHECKBOX}
      />
    </label>
  );
}

function CompleteCell({ task }: { readonly task: TaskRow }) {
  // The round completion toggle trails the row. An archived row gets none:
  // its status is settled work (ADR-0008).
  const viewer = useViewer();
  if (task.archived_at !== null || !mayChangeTask(viewer, task)) return null;

  return (
    // A click on the label's padding toggles the circle; it must not also open the task.
    <label className={BOX_TARGET} onClick={(event) => event.stopPropagation()}>
      <CompleteToggle task={task} />
    </label>
  );
}

/**
 * Lives inside the title cell rather than in a column of its own: an archive-only column would
 * be empty on every live row.
 */
function RestoreButton({ task }: { readonly task: TaskRow }) {
  const api = useContext(ArchiveContext);
  if (api === null || task.archived_at === null) return null;

  return (
    <button
      type="button"
      data-testid="master-list-restore"
      disabled={api.restoringId === task.id}
      title={tr("Restore (attached files do not come back)")}
      onClick={(event) => {
        event.stopPropagation();
        api.restore(task.id);
      }}
      className={cx(
        SMALL_ACTION,
        "border-border text-text-muted hover:border-teal hover:text-teal",
      )}
    >
      {api.restoringId === task.id ? tr("Restoring…") : tr("Restore")}
    </button>
  );
}

function TitleCell({ row }: { readonly row: MasterRow }) {
  const { task, tags } = row;
  return (
    <span className="master-list__title">
      {/* docs/03 §2 — HITL leads the title: it is the first thing the default order sorts on. */}
      {task.is_ai_blocker ? <HitlBadge className="shrink-0" /> : null}
      {task.parent_task_id === null ? null : (
        <span aria-hidden="true" className="text-text-muted">
          ↳
        </span>
      )}
      <span className="master-list__title-text">{task.title}</span>
      {tags.map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
      {task.archived_at === null ? null : (
        <>
          <ArchiveBadge archivedAt={task.archived_at} className="shrink-0" />
          <RestoreButton task={task} />
        </>
      )}
    </span>
  );
}

function UrgencyCell({ task }: { readonly task: TaskRow }) {
  // docs/03 §2 — an `is_ai_blocker` task always shows the urgent pulse, whatever its priority.
  return <PriorityDot priority={task.is_ai_blocker ? "urgent" : task.priority} />;
}

/**
 * A short lead word ("de ", "para ") that a card needs and a table column (which has a header)
 * does not: `master-list.css` shows it only in the card layout.
 */
function Lead({ children }: { readonly children: string }) {
  return <span className="master-list__lead">{children}</span>;
}

/** The muted em dash of an absent value in a table cell; a card leaves the cell out. */
function NoValue({ label }: { readonly label: string }) {
  return (
    <span className="master-list__none text-text-muted" title={label}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Who created the task (owner, an agent, Atlas, a guest, an integration). */
function CreatorCell({ task }: { readonly task: TaskRow }) {
  const creator = taskCreator(task, useViewer().names);
  const sentence =
    creator.kind === "agent"
      ? tr("Created by agent {label}", { label: creator.label })
      : creator.kind === "integration"
        ? tr("Created by integration {label}", { label: creator.label })
        : tr("Created by {value}", {
            value:
              creator.kind === "owner" || creator.kind === "person" || creator.kind === "atlas"
                ? creator.label
                : CREATOR_KIND_LABEL[creator.kind],
          });

  return (
    <span data-testid="task-creator" data-creator={creator.kind} className="min-w-0">
      <MetaText title={sentence}>
        <Lead>{`${tr("by")} `}</Lead>
        {creator.kind === "owner" ? ownerLabel() : creator.label}
      </MetaText>
    </span>
  );
}

function AssigneeCell({ row }: { readonly row: MasterRow }) {
  const type = row.task.assignee_type;
  if (type === "unassigned" && row.assigneeName === null) {
    return <NoValue label={ASSIGNEE_TYPE_LABEL.unassigned} />;
  }
  const name = row.assigneeName ?? ASSIGNEE_TYPE_LABEL[type];
  return (
    <MetaText title={row.assigneeName === null ? name : `${ASSIGNEE_TYPE_LABEL[type]}: ${name}`}>
      <Lead>{`${tr("for")} `}</Lead>
      {name}
    </MetaText>
  );
}

function DeadlineCell({ task }: { readonly task: TaskRow }) {
  const now = useContext(NowContext);
  // Pre-mount there is no clock, so there is no countdown to render (and nothing for hydration
  // to disagree about). No deadline renders nothing at all (docs/03 §4).
  if (now === null) return null;

  return (
    <DeadlineBar
      createdAt={task.created_at}
      deadlineAt={task.deadline_at}
      status={task.status}
      completedAt={task.completed_at}
      now={new Date(now)}
      className="w-full"
    />
  );
}

function UpdatedCell({ task }: { readonly task: TaskRow }) {
  const now = useContext(NowContext);
  if (now === null) return null;
  return (
    <time
      dateTime={task.updated_at}
      title={formatDateTime(task.updated_at)}
      className="text-text-muted whitespace-nowrap tabular-nums"
    >
      {formatRelative(task.updated_at, now)}
    </time>
  );
}

/* -------------------------------------------------------------------------- */
/* columns                                                                     */
/* -------------------------------------------------------------------------- */

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, MasterRow>();

const columns = helper.columns([
  // Square = selection, round = completion (owner rule): the square multi-select
  // checkbox leads the row and the round completion circle trails it, so the shapes — not the
  // positions — are what tells the two apart. Ticking the leading box counts into the
  // toolbar's bulk actions ("n selecionadas").
  helper.display({
    id: "select",
    header: () => <SelectAllCell />,
    cell: (info) => <SelectCell task={info.row.original.task} />,
  }),
  helper.display({
    id: "urgency",
    header: () => <span className="sr-only">{tr("Urgency")}</span>,
    cell: (info) => <UrgencyCell task={info.row.original.task} />,
  }),
  helper.accessor((row) => row.task.title, {
    id: "title",
    header: () => tr("Task"),
    cell: (info) => <TitleCell row={info.row.original} />,
  }),
  helper.accessor((row) => row.projectName, {
    id: "project",
    header: () => tr("Project"),
    cell: (info) => <MetaText title={info.getValue()}>{info.getValue()}</MetaText>,
  }),
  helper.accessor((row) => taskCreator(row.task).label, {
    id: "creator",
    header: () => tr("Created by"),
    cell: (info) => <CreatorCell task={info.row.original.task} />,
  }),
  helper.accessor((row) => row.assigneeName ?? "", {
    id: "assignee",
    header: () => tr("Assignee"),
    cell: (info) => <AssigneeCell row={info.row.original} />,
  }),
  // The status is the row's only pill.
  helper.accessor((row) => row.task.status, {
    id: "status",
    header: () => tr("Status"),
    cell: (info) => <StatusPill kind="task" status={info.getValue()} />,
  }),
  helper.display({
    id: "deadline",
    header: () => tr("Deadline"),
    cell: (info) => <DeadlineCell task={info.row.original.task} />,
  }),
  helper.display({
    id: "updated",
    header: () => tr("Updated"),
    cell: (info) => <UpdatedCell task={info.row.original.task} />,
  }),
  helper.display({
    id: "complete",
    header: () => <span className="sr-only">{tr("Complete")}</span>,
    cell: (info) => <CompleteCell task={info.row.original.task} />,
  }),
]);

/* -------------------------------------------------------------------------- */
/* rows                                                                        */
/* -------------------------------------------------------------------------- */

type MasterListRowProps = {
  readonly row: Row<typeof features, MasterRow>;
  readonly onOpen: (task: TaskRow) => void;
};

const MasterListRow = memo(function MasterListRow({ row, onOpen }: MasterListRowProps) {
  const { task } = row.original;

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTableRowElement>): void => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const sibling =
        event.key === "ArrowDown"
          ? event.currentTarget.nextElementSibling
          : event.currentTarget.previousElementSibling;
      if (sibling instanceof HTMLElement) {
        event.preventDefault();
        sibling.focus();
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      onOpen(task);
    }
  };

  return (
    <tr
      role="row"
      tabIndex={0}
      data-testid="master-list-row"
      data-task-id={task.id}
      data-archived={task.archived_at === null ? undefined : "1"}
      aria-label={tr("Task: {title}", { title: task.title })}
      onClick={() => onOpen(task)}
      onKeyDown={handleKeyDown}
      className="master-list__row"
    >
      {row.getAllCells().map((cell) => (
        <td key={cell.id} role="cell" data-col={cell.column.id} className="master-list__cell">
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
        </td>
      ))}
    </tr>
  );
});

/* -------------------------------------------------------------------------- */
/* list                                                                        */
/* -------------------------------------------------------------------------- */

export type MasterListProps = {
  readonly snapshot: GraphSnapshot;
  readonly agents?: readonly AgentOption[];
  /** "partilhar seleção" reads the checked task ids from here. */
  readonly onSelectionChange?: (taskIds: readonly string[]) => void;
};

export function MasterList({ snapshot, agents = NO_AGENTS, onSelectionChange }: MasterListProps) {
  const viewer = useViewer();
  const owner = viewer.role === "owner";
  const searchParams = useSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const now = useCanvasClockSource();

  /* ------------------------------------------------------------------ data */

  const projectNames = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project.name])),
    [snapshot.projects],
  );

  const agentNames = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent.name])),
    [agents],
  );

  const tagsFor = useMemo(() => tagsByProject(snapshot.tags, snapshot.projectTags), [snapshot]);
  const boardsFor = useMemo(
    () => boardsByProject(snapshot.boards, snapshot.boardProjects),
    [snapshot],
  );

  /* --------------------------------------------------------------- archive */

  /**
   * One fetch per (mode, project) — the archive is a server read, not part of the live snapshot,
   * and the remaining filters are applied locally so toggling a chip does not re-query.
   *
   * The loaded page carries the key it was loaded for, which is what makes "loading" a *derived*
   * value: there is no state to set synchronously when the toggle flips, only a key that no
   * longer matches. `null` is the key of "not in the archive at all". "Tentar de novo" after a
   * failed read bumps `attempt`, which changes the key the same way.
   */
  const [attempt, setAttempt] = useState(0);
  const archiveKey = filters.archived ? `${filters.projectId ?? ""}#${attempt}` : null;
  const retryArchive = useCallback(() => setAttempt((current) => current + 1), []);

  const [archive, setArchive] = useState<{
    readonly key: string | null;
    readonly tasks: readonly TaskRow[];
    readonly ok: boolean;
  }>({ key: null, tasks: NO_TASKS, ok: true });

  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (archiveKey === null) return;

    let cancelled = false;

    void safeAction(() => listArchivedTasks({ projectId: filters.projectId })).then((result) => {
      if (cancelled) return;
      setArchive({ key: archiveKey, tasks: result.ok ? result.tasks : NO_TASKS, ok: result.ok });
    });

    return () => {
      cancelled = true;
    };
  }, [archiveKey, filters.projectId]);

  const archiveLoaded = archive.key === archiveKey;
  const archivedTasks = archiveLoaded ? archive.tasks : NO_TASKS;
  const archiveStatus: "idle" | "loading" | "error" = !filters.archived
    ? "idle"
    : !archiveLoaded
      ? "loading"
      : archive.ok
        ? "idle"
        : "error";

  /**
   * "Purgar agora" — the same drain the 03:30 cron runs (`drainPurgeQueue`), for when the owner does
   * not want to wait a night for a client's files to leave the bucket.
   */
  const [purging, setPurging] = useState(false);

  const purgeNow = useCallback((): void => {
    setPurging(true);
    setNotice(null);

    void safeAction(() => purgeArchiveNow()).then((result) => {
      setPurging(false);
      setNotice(
        result.ok
          ? tr("Purge complete: {purged} file(s) removed", { purged: result.purged }) +
              (result.failed > 0
                ? tr(", {failed} to retry tonight.", { failed: result.failed })
                : ".")
          : result.error.message,
      );
    });
  }, []);

  const restore = useCallback((taskId: string): void => {
    setRestoringId(taskId);
    setNotice(null);

    void safeAction(() => unarchiveTask(taskId)).then((result) => {
      setRestoringId(null);
      if (!result.ok) {
        setNotice(result.error.message);
        return;
      }
      // It is live work again, so it leaves this list and rejoins the snapshot on revalidation.
      setArchive((current) => ({
        ...current,
        tasks: current.tasks.filter((task) => task.id !== taskId),
      }));
      setNotice(tr("Task restored. Attached files may already have been removed."));
    });
  }, []);

  const archiveApi = useMemo<ArchiveApi>(() => ({ restore, restoringId }), [restore, restoringId]);

  const sourceTasks = filters.archived ? archivedTasks : snapshot.tasks;

  const rows = useMemo<readonly MasterRow[]>(
    () =>
      sortTasks(sourceTasks, filters.sortMode).map((task) => ({
        task,
        projectName:
          task.project_id === null
            ? INBOX_LABEL
            : (projectNames.get(task.project_id) ?? INBOX_LABEL),
        assigneeName: task.assignee_id === null ? null : (agentNames.get(task.assignee_id) ?? null),
        tags: task.project_id === null ? [] : (tagsFor.get(task.project_id) ?? []),
        boards: task.project_id === null ? [] : (boardsFor.get(task.project_id) ?? []),
      })),
    [sourceTasks, filters.sortMode, projectNames, agentNames, tagsFor, boardsFor],
  );

  const me = viewer.role === "member" ? viewer.id : null;
  const data = useMemo(
    () => rows.filter((row) => matchesFilters(row, filters, me)),
    [rows, filters, me],
  );

  /* ------------------------------------------------------------- selection */

  const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY_SELECTION);

  // A task that left the snapshot (deleted, or its project archived) must not stay selected.
  const liveSelected = useMemo(() => {
    if (selected.size === 0) return selected;
    const live = new Set(rows.map((row) => row.task.id));
    const next = new Set<string>();
    for (const id of selected) if (live.has(id)) next.add(id);
    return next.size === selected.size ? selected : next;
  }, [selected, rows]);
  if (liveSelected !== selected) setSelected(liveSelected);

  // "Selecionar todas" must not tick rows that have no checkbox.
  const visibleIds = useMemo(
    () =>
      data
        .filter((row) => row.task.archived_at === null && mayChangeTask(viewer, row.task))
        .map((row) => row.task.id),
    [data, viewer],
  );
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => liveSelected.has(id));
  const someSelected = liveSelected.size > 0;

  const toggle = useCallback((taskId: string): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(taskId)) next.add(taskId);
      return next;
    });
  }, []);

  const toggleAll = useCallback((): void => {
    setSelected((current) => {
      const everyVisible = visibleIds.length > 0 && visibleIds.every((id) => current.has(id));
      const next = new Set(current);
      for (const id of visibleIds) {
        if (everyVisible) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, [visibleIds]);

  const clearSelection = useCallback(() => setSelected(EMPTY_SELECTION), []);

  useEffect(() => {
    onSelectionChange?.([...liveSelected]);
  }, [liveSelected, onSelectionChange]);

  const selectionApi = useMemo<SelectionApi>(
    () => ({ selected: liveSelected, toggle, toggleAll, allSelected, someSelected }),
    [liveSelected, toggle, toggleAll, allSelected, someSelected],
  );

  /* ------------------------------------------------------------------- URL */

  const writeParams = useCallback((params: URLSearchParams): void => {
    const query = params.toString();
    replaceUrl(homeUrl(query));
  }, []);

  // The free-text query is debounced: every keystroke used to write the URL, which
  // re-ran the server loader (a full graph read) per key. The URL write is now client-only
  // (`replaceUrl`), so the delay only coalesces typing into one list re-render and is short. The chip filters stay immediate —
  // they are deliberate single actions, not typing. Refs so a flush never applies a stale
  // filter object over a filter changed while the timer ran.
  const filtersRef = useRef(filters);
  const paramsRef = useRef(searchParams);
  const queryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    filtersRef.current = filters;
    paramsRef.current = searchParams;
  });

  useEffect(
    () => () => {
      if (queryTimer.current !== null) clearTimeout(queryTimer.current);
    },
    [],
  );

  /**
   * The search box shows what the owner typed, not what the URL says yet. It used to be bound
   * to `filters.query` (the URL), which this debounce writes 120 ms later, so React put the old
   * value back after every key and fast typing kept only the last letter ("servidor" → "r").
   * The draft is the field's value; the URL only catches up with it. A URL change is taken into
   * the field whenever no keystroke is waiting for its URL write (back/forward, a link, the
   * palette). Focus no longer blocks it: with the caret still in the box, a
   * Back left the old text in the field while the list filtered by the new `q`. A keystroke
   * waiting is the only thing a URL change must not type over. A deliberate reset ("Limpar
   * filtros") sets the draft itself, below.
   */
  const [queryDraft, setQueryDraft] = useState(filters.query);
  const [queryPending, setQueryPending] = useState(false);
  const [seenQuery, setSeenQuery] = useState(filters.query);
  if (filters.query !== seenQuery) {
    setSeenQuery(filters.query);
    if (!queryPending) setQueryDraft(filters.query);
  }

  const handleFilterChange = useCallback(
    (patch: Partial<MasterListFilters>): void => {
      const { query, ...rest } = patch;
      // Only a query-only patch (typing) is debounced. A patch that also carries other fields
      // ("limpar filtros" sets `query: ""` with everything else) is written at once, whole: it
      // used to take the debounce path and write the query alone, leaving the other filters on.
      if (query !== undefined && Object.keys(rest).length === 0) {
        setQueryDraft(query);
        setQueryPending(true);
        if (queryTimer.current !== null) clearTimeout(queryTimer.current);
        queryTimer.current = setTimeout(() => {
          queryTimer.current = null;
          setQueryPending(false);
          writeParams(
            applyFilters(new URLSearchParams(paramsRef.current.toString()), {
              ...filtersRef.current,
              query,
            }),
          );
        }, QUERY_DEBOUNCE_MS);
        return;
      }
      // This patch sets the query itself, so a keystroke still waiting must not overwrite it.
      if (query !== undefined) {
        setQueryDraft(query);
        setQueryPending(false);
        if (queryTimer.current !== null) {
          clearTimeout(queryTimer.current);
          queryTimer.current = null;
        }
      }
      writeParams(
        applyFilters(new URLSearchParams(searchParams.toString()), { ...filters, ...patch }),
      );
    },
    [filters, searchParams, writeParams],
  );

  /**
   * Row click opens the slide-over: `?project=&task=`. An unfiled inbox
   * task has no project to open the panel on, so it only sets `?task=` — the inbox drawer
   * is what reads that.
   */
  const handleOpen = useCallback(
    (task: TaskRow): void => {
      const params = new URLSearchParams(searchParams.toString());
      if (task.project_id === null) params.delete(PROJECT_PARAM);
      else params.set(PROJECT_PARAM, task.project_id);
      params.set(TASK_PARAM, task.id);
      writeParams(params);
    },
    [searchParams, writeParams],
  );

  /** The empty list's way to the first task: the canvas, where projects and their tasks start. */
  const openCanvas = useCallback((): void => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("view", "canvas");
    writeParams(params);
  }, [searchParams, writeParams]);

  /* ----------------------------------------------------------------- table */

  const table = useTable({ features, columns, data, getRowId: (row) => row.task.id });

  const projectOptions = useMemo(
    () => snapshot.projects.map((project) => ({ id: project.id, name: project.name })),
    [snapshot.projects],
  );

  // "partilhar seleção": a `task_list` guest link over exactly the checked rows.
  const selectedIds = useMemo(() => [...liveSelected], [liveSelected]);

  /**
   * The four states of the list region. A failed archive read is an
   * error with a retry, never an empty list; loading draws the shape of the rows.
   */
  const region = ((): ReactNode => {
    if (archiveStatus === "loading") {
      return (
        <Skeleton
          variant="table-rows"
          rows={6}
          columns={4}
          label={tr("Loading the archive…")}
          className="px-3 py-2 sm:px-4"
        />
      );
    }
    if (archiveStatus === "error") {
      return (
        <ErrorState
          data-testid="master-list-error"
          title={tr("Could not read the archive")}
          description={tr(
            "The live list was not affected. Try again; if it persists, check the Supabase status in Sentinel.",
          )}
          action={
            <button type="button" className={BUTTON} onClick={retryArchive}>
              {tr("Try again")}
            </button>
          }
        />
      );
    }
    if (data.length > 0) return null;
    if (rows.length > 0) {
      if (filters.projectId !== null && accessTo(viewer, filters.projectId).work === "none") {
        return (
          <div className="p-6">
            <ClosedPart part="work" />
          </div>
        );
      }
      return (
        <EmptyState
          data-testid="master-list-empty"
          title={tr("No tasks match the filters")}
          description={tr("Change or clear the filters to see more tasks.")}
          action={
            isFiltered(filters) ? (
              <button
                type="button"
                className={BUTTON}
                onClick={() => handleFilterChange(clearedFilters(filters))}
              >
                {tr("Clear filters")}
              </button>
            ) : null
          }
        />
      );
    }
    if (filters.archived) {
      return (
        <EmptyState
          data-testid="master-list-empty"
          title={tr("The archive is empty")}
          description={tr("Tasks you archive show up here until the purge deletes their files.")}
        />
      );
    }
    return (
      <EmptyState
        data-testid="master-list-empty"
        title={tr("No tasks yet")}
        description={
          owner
            ? tr(
                "Create a project on the canvas and add tasks to it, or write one in Triage, at the top. Tasks opened by agents also show up here.",
              )
            : tr("The tasks of your projects show up here.")
        }
        action={
          <button type="button" className={BUTTON_PRIMARY} onClick={openCanvas}>
            {tr("Go to canvas")}
          </button>
        }
      />
    );
  })();

  return (
    <NowContext value={now}>
      <SelectionContext value={selectionApi}>
        <ArchiveContext value={archiveApi}>
          <div
            className="master-list flex h-full flex-col"
            data-testid="master-list"
            data-archive={filters.archived ? "1" : undefined}
          >
            <Toolbar
              filters={filters}
              query={queryDraft}
              projects={projectOptions}
              agents={agents}
              tags={snapshot.tags}
              boards={snapshot.boards}
              visibleCount={data.length}
              totalCount={rows.length}
              onChange={handleFilterChange}
            />

            {filters.archived ? (
              <div className="border-border flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2 sm:px-4">
                <p className="text-text-muted text-xs">
                  {tr("Archive: the files of these tasks are deleted by the purge.")}
                </p>
                <button
                  type="button"
                  data-testid="master-list-purge-now"
                  disabled={purging}
                  onClick={purgeNow}
                  className={cx(SMALL_ACTION, "border-orange/50 text-orange hover:bg-orange/10")}
                >
                  {purging ? tr("Purging…") : tr("Purge now")}
                </button>
              </div>
            ) : null}

            <div className="master-list__scroll flex-1 overflow-auto overscroll-contain">
              {data.length > 0 ? (
                <table
                  role="table"
                  className="master-list__table"
                  aria-label={tr("Master task list")}
                >
                  <thead role="rowgroup" className="master-list__head">
                    {table.getHeaderGroups().map((group) => (
                      <tr key={group.id} role="row">
                        {group.headers.map((header) => (
                          <th
                            key={header.id}
                            role="columnheader"
                            scope="col"
                            data-col={header.column.id}
                            className="master-list__th label"
                          >
                            {header.isPlaceholder
                              ? null
                              : flexRender(header.column.columnDef.header, header.getContext())}
                          </th>
                        ))}
                      </tr>
                    ))}
                  </thead>
                  <tbody role="rowgroup">
                    {table.getRowModel().rows.map((row) => (
                      <MasterListRow key={row.id} row={row} onOpen={handleOpen} />
                    ))}
                  </tbody>
                </table>
              ) : (
                region
              )}
            </div>

            {notice === null ? null : (
              <p
                role="status"
                data-testid="master-list-notice"
                className="text-text-muted border-border border-t px-3 py-2 text-xs sm:px-4"
              >
                {notice}
              </p>
            )}

            {/* The list's last band, after the rows in the DOM as on screen. */}
            <SelectionBar
              count={liveSelected.size}
              actions={
                <>
                  {owner ? (
                    <ShareButton scope="task_list" taskIds={selectedIds} className={BUTTON} />
                  ) : null}
                  <BulkActions ids={selectedIds} onDone={clearSelection} />
                </>
              }
              onClear={clearSelection}
            />
          </div>
        </ArchiveContext>
      </SelectionContext>
    </NowContext>
  );
}
