"use client";

/**
 * The project panel (docs/03-DESIGN-SYSTEM.md §5: "desktop dashboard ≥ `md`, sheet
 * below").
 *
 * Selection lives in the URL: `?project=<id>` opens the panel and
 * `?project=<id>&task=<id>` opens one task's detail — the deep link the monitor's Telegram
 * fallback sends. Closing removes both params, so the browser Back button and the panel agree.
 *
 * Below `md` the panel is a right-hand rail (a full-screen sheet on a phone): nothing covers the
 * canvas, so a cloud left of the rail can still be dragged and the canvas still pans while the
 * panel is open. It is `aria-modal` with a Tab trap all the same, because for a keyboard or
 * screen-reader user the panel *is* the current context; `Esc` returns them to the canvas.
 *
 * From `wide` (60rem) up it is instead a centred **project dashboard**:
 * `min(1120px, 100vw − 4rem)` under the 56 px top bar, over a dimming backdrop, in two
 * independently scrolling columns. A 440 px rail could show a task title or its metadata, never
 * both. Clicking the backdrop or pressing `Esc` closes it.
 * The top bar stays above (`z-40` vs its 60).
 *
 * Content first. The left column leads with what the project is
 * (phase, Contexto, Objetivos), then what it is tied to (tags, boards, repos, links), its reports
 * and its notes log; how its node is painted on the canvas (cover, active/paused, opacity) is
 * last, folded into "Aparência do nó". The right column is the work alone: the reports moved out
 * of the old "Tarefas | Relatórios" tabs into the left column, where they are visible without a
 * click. The surface is the opaque `panel` (blur only at its edge), the breakpoints are the two
 * of ADR-0022: a full-screen sheet under 40rem, the 440 px rail from 40rem, the dashboard from
 * 60rem. Below 60rem the two columns are the "Resumo | Trabalho" pages.
 *
 * Data comes from the live `GraphSnapshot` the canvas already holds (`useLiveGraph`), so a
 * Realtime change to a task shows up here without a refetch. Every write is a Server Action
 * from `src/actions/tasks.ts`, applied optimistically through `useOptimistic` and reverted by
 * the next authoritative snapshot when the action fails.
 */
import { tr } from "@/i18n/work";
import { ClosedPart } from "@/components/people/ClosedPart";
import { ProjectAccess } from "@/components/people/ProjectAccess";
import { ProjectMoney } from "@/components/people/ProjectMoney";
import { useAccess, useIsOwner, useViewer } from "@/components/people/viewer-context";
import { assignable } from "@/lib/people/viewer";
import {
  useCallback,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useSearchParams } from "next/navigation";
import { homeUrl, replaceUrl } from "@/lib/url/replace-url";
import {
  bulkUpdateTasks,
  createSubtask,
  createTasks,
  deleteTask,
  restoreTask,
  setTaskStatus,
  updateProjectNotes,
  updateTask,
  type UpdateTaskInput,
} from "@/actions/tasks";
import { NotesPanel } from "@/components/notes/NotesPanel";
import { ProjectCrm } from "@/components/crm/ProjectCrm";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { useToast } from "@/components/shell/Toaster";
import { NodeStyleControls } from "@/components/canvas/NodeStyleControls";
import type { BulkApplyResult, BulkPatch } from "@/components/tasks/BulkActions";
import { MARKDOWN_SCOPE } from "@/components/tasks/markdown-scope";
import {
  QuickAddTasks,
  type QuickAddResult,
  type QuickTaskDraft,
} from "@/components/tasks/QuickAddTasks";
import { ArchiveProjectButton } from "@/components/projects";
import { renameProject } from "@/actions/projects";
import { CoverUpload } from "@/components/projects/CoverUpload";
import { TagPicker } from "@/components/tags";
import { BoardPicker } from "@/components/boards";
import { ProjectLinks } from "@/components/projects/ProjectLinks";
import { ProjectRepos } from "@/components/projects/ProjectRepos";
import { PhaseCard } from "@/components/projects/PhaseCard";
import { PhaseChip } from "@/components/projects/PhaseChip";
import { ReportsTab } from "@/components/reports/ReportsTab";
import { ShareButton } from "@/components/share";
import { BUTTON_PRIMARY, cx, Kbd, SectionLabel } from "@/components/ui";
import type { WritableTaskStatus } from "@/lib/contracts/common";
import type { GraphSnapshot, ProjectRow, ProjectStats } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { undoStatus } from "@/lib/tasks/undo-status";
import { TEMP_PREFIX, isOptimisticTaskId } from "@/lib/tasks/optimistic";
import type { TaskRow } from "@/lib/tasks/sort";
import "./slide-over.css";
import { ProjectNotes } from "./ProjectNotes";
import { ProjectTitle } from "./ProjectTitle";
import { TaskList } from "./TaskList";
import type { AgentOption, TaskActions, TaskFormValues } from "./types";

const PROJECT_PARAM = "project";
const TASK_PARAM = "task";

/** Icon-only close control shared by the panel header and the "not found" fallback below. */
const CLOSE_BUTTON =
  "text-text-muted hover:text-teal focus-visible:ring-teal inline-flex size-11 shrink-0 items-center justify-center rounded-control outline-none transition-colors focus-visible:ring-2";

function CloseIconButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className={CLOSE_BUTTON}
      aria-label={tr("Close panel")}
      title={tr("Close panel")}
      onClick={onClick}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4">
        <line
          x1="4"
          y1="4"
          x2="12"
          y2="12"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <line
          x1="12"
          y1="4"
          x2="4"
          y2="12"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * The dashboard's backdrop. Only from `wide` (60rem) up: below that the panel is a
 * rail or a sheet and the canvas behind it stays draggable, which is the behaviour docs/09
 * describes and the phone layout was verified against.
 *
 * It closes on click, but only when the *whole* gesture happened on the backdrop: a drag that
 * starts on a slider or a text selection inside the panel and ends out here must not dismiss
 * the panel and lose the edit.
 */
function Backdrop({ onClose }: { onClose: () => void }) {
  const armed = useRef(false);

  return (
    <div
      data-testid="slide-over-backdrop"
      aria-hidden="true"
      className="fixed inset-0 top-14 z-30 hidden bg-black/50 wide:block"
      onMouseDown={(event) => {
        armed.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const hit = armed.current && event.target === event.currentTarget;
        armed.current = false;
        if (hit) onClose();
      }}
    />
  );
}

/**
 * Adding one or many tasks is the panel's one primary action, easy to reach in any project and pinned where it cannot scroll away: in the
 * header from 40rem up, and on a phone floating at the bottom of the sheet, under the thumb.
 *
 * It opens the multi-add composer, which adds one task or many, hence the plural.
 * The `n` shortcut is a key hint (`Kbd`, hidden on touch screens) beside the words, and the
 * shortcut itself is announced through `aria-keyshortcuts`; it used to read "＋ Tarefas n".
 */
function AddTasksButton({
  open,
  onClick,
  testId = "add-tasks",
  block = false,
}: {
  open: boolean;
  onClick: () => void;
  testId?: string;
  block?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      className={cx(BUTTON_PRIMARY, block && "w-full")}
      aria-expanded={open}
      aria-keyshortcuts="n"
      onClick={onClick}
    >
      <span aria-hidden="true">＋</span>
      {tr("Add tasks")}
      <Kbd className="ml-1">n</Kbd>
    </button>
  );
}

type MutationOutcome =
  { readonly ok: true } | { readonly ok: false; readonly error: { readonly message: string } };

/* -------------------------------------------------------------------------- */
/* optimistic model                                                            */
/* -------------------------------------------------------------------------- */

type TaskPatch =
  | { readonly kind: "create"; readonly task: TaskRow }
  /** A whole `createTasks` batch lands as one optimistic patch. */
  | { readonly kind: "create-many"; readonly tasks: readonly TaskRow[] }
  | { readonly kind: "update"; readonly id: string; readonly patch: Partial<TaskRow> }
  /** One bulk-bar write over the checked set, painted in a single pass. */
  | {
      readonly kind: "update-many";
      readonly ids: readonly string[];
      readonly patch: Partial<TaskRow>;
    }
  | { readonly kind: "delete"; readonly id: string };

function applyTaskPatch(tasks: readonly TaskRow[], patch: TaskPatch): readonly TaskRow[] {
  switch (patch.kind) {
    case "create":
      return [...tasks, patch.task];
    case "create-many":
      return [...tasks, ...patch.tasks];
    case "update":
      return tasks.map((task) => (task.id === patch.id ? { ...task, ...patch.patch } : task));
    case "update-many": {
      const ids = new Set(patch.ids);
      return tasks.map((task) => (ids.has(task.id) ? { ...task, ...patch.patch } : task));
    }
    case "delete":
      // A deleted parent takes its subtasks with it (`on delete cascade`, docs/01 §3).
      return tasks.filter((task) => task.id !== patch.id && task.parent_task_id !== patch.id);
  }
}

function draftTask(
  values: TaskFormValues,
  projectId: string | null,
  parentTaskId: string | null,
): TaskRow {
  const now = new Date().toISOString();
  const id = `${TEMP_PREFIX}${globalThis.crypto?.randomUUID?.() ?? now}`;

  return {
    id,
    project_id: projectId,
    parent_task_id: parentTaskId,
    title: values.title,
    description_md: values.description_md,
    status: projectId === null ? "inbox" : "todo",
    priority: values.priority,
    is_ai_blocker: values.is_ai_blocker,
    // The real `assignee_type` is derived server-side from `agents.kind`; until the snapshot
    // comes back the chip stays neutral rather than guessing.
    assignee_type: "unassigned",
    assignee_id: values.assignee_id,
    // The server resolves `undefined` to the project's primary repo; the draft cannot know
    // which that is, so it paints no pin until the snapshot comes back.
    repo_id: values.repo_id ?? null,
    created_by: null,
    edited_by: null,
    origin: "ui",
    source: null,
    external_ref: null,
    idempotency_key: null,
    deadline_at: values.deadline_at,
    started_at: null,
    completed_at: null,
    sort_order: 0,
    metadata: {},
    result_md: null,
    archived_at: null,
    deleted_at: null,
    created_at: now,
    updated_at: now,
  };
}

/* -------------------------------------------------------------------------- */
/* panel                                                                       */
/* -------------------------------------------------------------------------- */

export interface SlideOverPanelProps {
  project: ProjectRow;
  /** All tags + project↔tag links from the live snapshot (for the TagPicker). */
  tags?: GraphSnapshot["tags"];
  projectTags?: GraphSnapshot["projectTags"];
  /** Boards (title cards) this project can belong to. */
  boards?: GraphSnapshot["boards"];
  boardProjects?: GraphSnapshot["boardProjects"];
  tasks: readonly TaskRow[];
  stats?: ProjectStats | undefined;
  agents: readonly AgentOption[];
  selectedTaskId: string | null;
  onSelectTask: (taskId: string | null) => void;
  onClose: () => void;
}

export function SlideOverPanel({
  project,
  tags = [],
  projectTags = [],
  boards = [],
  boardProjects = [],
  tasks,
  stats,
  agents,
  selectedTaskId,
  onSelectTask,
  onClose,
}: SlideOverPanelProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const viewer = useViewer();
  const owner = useIsOwner();
  const access = useAccess(project.id);
  const mayAddTasks = access.work === "write";
  const [error, setError] = useState<string | null>(null);
  /** The multi-add composer, opened by the header button or by `n`. */
  const [quickOpen, setQuickOpen] = useState(false);
  /**
   * Below 60rem (CSS shows both columns from `wide`): the panel's two columns become two pages
   * behind a switch, "Resumo" (phase, context, objectives, links, reports, notes) and "Trabalho"
   * (the task list). Stacked, a long summary pushed the tasks several screens down. A selected
   * task (a row, a deep link, a report's "abrir tarefa"), or "Adicionar tarefas", opens the work
   * page; a new project starts on the summary.
   */
  const [mobilePage, setMobilePage] = useState<"summary" | "work">(
    selectedTaskId === null ? "summary" : "work",
  );
  const [pageFor, setPageFor] = useState({ project: project.id, task: selectedTaskId });
  if (pageFor.project !== project.id || pageFor.task !== selectedTaskId) {
    setPageFor({ project: project.id, task: selectedTaskId });
    setMobilePage(selectedTaskId === null ? "summary" : "work");
  }
  const [, startTransition] = useTransition();
  const toast = useToast();

  /**
   * Per-mutation busy state. The panel used one `useTransition` flag for everything,
   * so saving the project notes froze the subtask input, both composers and the status select.
   * Now each surface freezes only while *its own* write is in flight: task ids for the list rows,
   * one flag each for the composers and the notes.
   */
  const [busyTasks, setBusyTasks] = useState<ReadonlySet<string>>(new Set<string>());
  const [quickBusy, setQuickBusy] = useState(false);
  const [notesBusy, setNotesBusy] = useState(false);

  const [optimisticTasks, patchTasks] = useOptimistic(tasks, applyTaskPatch);
  const [notes, patchNotes] = useOptimistic(
    { context_md: project.context_md, goals_md: project.goals_md },
    (current, next: { context_md?: string; goals_md?: string }) => ({ ...current, ...next }),
  );

  /* ------------------------------------------------------------ keyboard */

  // `Esc` closes from anywhere while the panel is open, not only from inside it — the
  // canvas keeps its own focus when a cloud is clicked. Only the top-most overlay
  // reacts, so a dialog opened from the panel is not closed together with the panel.
  useEscapeOverlay(onClose);

  // Move focus into the panel when it opens, so Tab cycles here and not through the canvas.
  useEffect(() => {
    const panel = panelRef.current;
    if (panel === null) return;
    const first = panel.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel).focus();
  }, [project.id]);

  /**
   * `n` opens the multi-add composer while the panel has focus. Guarded on the target
   * rather than on a global flag: the panel is full of text fields, and a shortcut that eats the
   * letter `n` inside a title would be worse than no shortcut at all.
   */
  const handleShortcut = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>): void => {
      if (!mayAddTasks) return;
      if (event.key !== "n" || event.metaKey || event.ctrlKey || event.altKey) return;
      // React bubbles keys from a portalled dialog opened in the panel (share, lightbox)
      // up to here; `n` on a button in that dialog is not aimed at the panel behind it.
      if (!event.currentTarget.contains(event.target as Node)) return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (target?.isContentEditable === true) return;

      event.preventDefault();
      setQuickOpen(true);
    },
    [mayAddTasks],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>): void => {
      if (event.key !== "Tab") {
        handleShortcut(event);
        return;
      }
      const panel = panelRef.current;
      if (panel === null) return;

      const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) return;

      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [handleShortcut],
  );

  /* -------------------------------------------------------------- writes */

  const setTaskBusy = useCallback((taskId: string | null, busy: boolean): void => {
    if (taskId === null) return;
    setBusyTasks((current) => {
      const next = new Set(current);
      if (busy) next.add(taskId);
      else next.delete(taskId);
      return next;
    });
  }, []);

  const run = useCallback(
    (
      optimistic: TaskPatch | null,
      action: () => Promise<MutationOutcome>,
      busyId: string | null = null,
    ): Promise<MutationOutcome> =>
      // Resolved from inside the transition (like `handleQuickCreate`) so `useOptimistic`'s value
      // is still live when the caller reacts to the outcome. The delete undo needs it.
      new Promise<MutationOutcome>((resolve) => {
        setError(null);
        setTaskBusy(busyId, true);
        startTransition(async () => {
          if (optimistic !== null) patchTasks(optimistic);
          const result = await safeAction(action);
          setTaskBusy(busyId, false);
          if (!result.ok) setError(result.error.message);
          resolve(result);
        });
      }),
    [patchTasks, setTaskBusy],
  );

  /**
   * The whole batch as one optimistic patch and one `createTasks` call. The promise is
   * resolved from inside the transition (rather than awaited outside it) because `useOptimistic`
   * only holds its value for the life of the transition that set it.
   */
  const handleQuickCreate = useCallback(
    (drafts: readonly QuickTaskDraft[]): Promise<QuickAddResult> =>
      new Promise<QuickAddResult>((resolve) => {
        setError(null);
        setQuickBusy(true);
        startTransition(async () => {
          const draftRows = drafts.map((draft) =>
            draftTask(
              {
                title: draft.title,
                description_md: "",
                priority: draft.priority,
                deadline_at: draft.deadline_at,
                assignee_id: draft.assignee_id,
                is_ai_blocker: draft.is_ai_blocker,
              },
              project.id,
              null,
            ),
          );
          patchTasks({ kind: "create-many", tasks: draftRows });

          const result = await safeAction(() =>
            createTasks(
              project.id,
              drafts.map((draft) => ({
                title: draft.title,
                priority: draft.priority,
                deadline_at: draft.deadline_at,
                assignee_id: draft.assignee_id,
                is_ai_blocker: draft.is_ai_blocker,
              })),
            ),
          );

          if (!result.ok) {
            setError(result.error.message);
            setQuickBusy(false);
            resolve({ ok: false, error: result.error });
            return;
          }

          // The rows become writable the moment the server knows them: swap each draft's temp
          // id for its real one. A single multi-row INSERT returns its ids in insertion order
          // (the batch's own `sort_order` records that order); map only on an exact count match,
          // otherwise leave the drafts for the next snapshot to replace wholesale.
          if (result.ids.length === draftRows.length) {
            draftRows.forEach((row, index) => {
              const realId = result.ids[index];
              if (realId !== undefined) {
                patchTasks({ kind: "update", id: row.id, patch: { id: realId } });
              }
            });
          }

          toast.success(
            drafts.length === 1
              ? tr("{count} task created.", { count: drafts.length })
              : tr("{count} tasks created.", { count: drafts.length }),
          );
          setQuickBusy(false);
          resolve({ ok: true });
        });
      }),
    [patchTasks, project.id, toast],
  );

  const actions: TaskActions = useMemo(() => {
    /**
     * A draft row (temp id, create still in flight) cannot be written: every action would
     * fail its `uuid` zod parse and answer a misleading "Invalid status." — say what is
     * actually happening instead. The window closes by itself the moment the create resolves
     * and the ids are swapped above.
     */
    const writable = (id: string): boolean => {
      if (!isOptimisticTaskId(id)) return true;
      toast.error(tr("The task is still being saved. Try again in a moment."));
      return false;
    };

    return {
      update: (id: string, patch: UpdateTaskInput) => {
        if (!writable(id)) return;
        return run(
          { kind: "update", id, patch: patch as Partial<TaskRow> },
          () => updateTask(id, patch),
          id,
        );
      },
      setStatus: (id: string, status: WritableTaskStatus) => {
        if (!writable(id)) return;
        // Read before the write: "Undo" puts the task back where it was, not always in "To do".
        const previous = undoStatus(tasks.find((task) => task.id === id)?.status);
        return run(
          { kind: "update", id, patch: { status } },
          () => setTaskStatus(id, status),
          id,
        ).then((result) => {
          // Moving to done (from the select *or* the row checkbox) offers the same
          // one-click recovery the master-list toggle has.
          if (result.ok && status === "done") {
            toast.success(tr("Task done."), {
              label: tr("Undo"),
              onClick: () => {
                void safeAction(() => setTaskStatus(id, previous)).then((undo) => {
                  if (!undo.ok) toast.error(undo.error.message);
                });
              },
            });
          }
        });
      },
      remove: (id: string) => {
        if (!writable(id)) return;
        if (id === selectedTaskId) onSelectTask(null);
        void run({ kind: "delete", id }, () => deleteTask(id), id).then((result) => {
          if (result.ok) {
            // The delete is soft; offer the undo for as long as the toast is up.
            toast.success(tr("Task deleted."), {
              label: tr("Undo"),
              // A failed undo used to vanish silently (or reject unhandled).
              onClick: () =>
                void safeAction(() => restoreTask(id)).then((undo) => {
                  if (!undo.ok)
                    toast.error(tr("Could not undo: {message}", { message: undo.error.message }));
                }),
            });
          }
        });
      },
      addSubtask: (parentId: string, values: TaskFormValues) => {
        if (!writable(parentId)) return;
        const draft = draftTask(values, project.id, parentId);
        return run(
          { kind: "create", task: draft },
          async () => {
            const result = await createSubtask(parentId, {
              title: values.title,
              description_md: values.description_md,
              priority: values.priority,
              deadline_at: values.deadline_at,
              assignee_id: values.assignee_id,
              is_ai_blocker: values.is_ai_blocker,
            });
            // Same swap as the batch: the new subtask is writable as soon as the server
            // answers, not only once the next snapshot lands.
            if (result.ok) patchTasks({ kind: "update", id: draft.id, patch: { id: result.id } });
            return result;
          },
          parentId,
        );
      },
      /**
       * The tray's bulk bar writes through the panel's optimistic layer, so a bulk
       * "Concluída" moves every checked row into the closed section on the same tick; on
       * failure the transition ends and `useOptimistic` reverts to the last snapshot.
       */
      bulkApply: (ids: readonly string[], patch: BulkPatch): Promise<BulkApplyResult> =>
        run({ kind: "update-many", ids, patch: patch as Partial<TaskRow> }, () =>
          bulkUpdateTasks([...ids], patch),
        ),
    };
  }, [onSelectTask, patchTasks, project.id, run, selectedTaskId, tasks, toast]);

  const handleNotes = useCallback(
    (next: { context_md?: string; goals_md?: string }): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        setError(null);
        setNotesBusy(true);
        startTransition(async () => {
          patchNotes(next);
          const result = await safeAction(() => updateProjectNotes(project.id, next));
          setNotesBusy(false);
          if (!result.ok) setError(result.error.message);
          else toast.success(tr("Notes saved."));
          resolve(result.ok);
        });
      }),
    [patchNotes, project.id, toast],
  );

  /** Rename the project; the slug never changes (agents address it by slug). */
  const handleRename = useCallback(
    async (name: string): Promise<boolean> => {
      setError(null);
      const result = await safeAction(() => renameProject(project.id, name));
      if (!result.ok) setError(result.error.message);
      else toast.success(tr("Project name saved."));
      return result.ok;
    },
    [project.id, toast],
  );

  /* -------------------------------------------------------------- render */

  // Only the counts that say something: "0 HITL" is noise.
  const counts = [
    {
      key: "pending",
      value: stats?.pending_count ?? 0,
      label: (n: number) => (n === 1 ? tr("pending", undefined, "one") : tr("pending")),
      tone: "text-text",
    },
    { key: "hitl", value: stats?.hitl_count ?? 0, label: () => "HITL", tone: "text-terracotta" },
    {
      key: "ai",
      value: stats?.ai_working_count ?? 0,
      label: () => tr("with agents"),
      tone: "text-orange",
    },
    {
      key: "done",
      value: stats?.done_count ?? 0,
      label: (n: number) => (n === 1 ? tr("done", undefined, "one") : tr("done")),
      tone: "text-teal",
    },
  ].filter((count) => count.value > 0);

  const openComposer = (): void => {
    setQuickOpen((open) => !open);
    setMobilePage("work");
  };

  return (
    <>
      <Backdrop onClose={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={tr("Project {name}", { name: project.name })}
        data-testid="slide-over"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        /* Three geometries, one element (see the module header): full-screen sheet, 440 px rail
           from `sm` (40rem), centred 1120 px dashboard from `wide` (60rem). `wide:` utilities are
           emitted after `sm:` ones, so the wider breakpoint wins the cascade on its own. */
        // Every markdown block in the panel (context, goals, task description and
        // result, notes, reports) in the kit's type: `MARKDOWN_SCOPE`.
        className={`slide-over ${MARKDOWN_SCOPE} panel fixed inset-0 z-40 flex flex-col overflow-hidden sm:top-14 sm:right-0 sm:bottom-0 sm:left-auto sm:w-[440px] sm:rounded-l-panel wide:right-auto wide:bottom-auto wide:left-1/2 wide:h-[calc(100dvh-3.5rem-2rem)] wide:w-[min(1120px,calc(100vw-4rem))] wide:-translate-x-1/2 wide:rounded-panel`}
      >
        {/* Pinned, not scrolled: on a phone the panel *is* the screen, so "Fechar" has to stay
            reachable however far down the task list the user has gone. Only the body below
            scrolls. Four flex children, re-ordered by `slide-over.css` per breakpoint: on a phone
            the name keeps row 1 to itself (bar the ✕), share and archive take row 2, and the add
            button floats at the bottom of the sheet; on the rail the add button takes a full row
            under the name; on the dashboard everything fits one row. */}
        <div className="slide-over__header">
          <div className="slide-over__title min-w-0">
            {/* The name is editable in place ("Renomear"); titles still wrap. */}
            <ProjectTitle
              key={project.id}
              name={project.name}
              onRename={handleRename}
              readOnly={!access.lead}
            />
            {/* The phase rides next to the summary; a row read before migration 041
                has no phase at all, and then nothing is drawn. */}
            {project.summary === null && !project.phase ? null : (
              <p className="text-text-muted mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {project.phase ? <PhaseChip phase={project.phase} /> : null}
                {project.summary === null ? null : (
                  <span className="min-w-0 wrap-anywhere">{project.summary}</span>
                )}
              </p>
            )}
          </div>

          <div className="slide-over__tools flex flex-wrap items-center gap-2">
            {/* A guest link for this whole project (docs/02 §5, scope `project`). */}
            {owner ? (
              <>
                <ShareButton scope="project" projectId={project.id} name={project.name} />
                <ArchiveProjectButton
                  projectId={project.id}
                  name={project.name}
                  onArchived={onClose}
                />
              </>
            ) : null}
          </div>

          <div className="slide-over__close">
            <CloseIconButton onClick={onClose} />
          </div>

          {/* The one button that must be impossible to miss. */}
          {mayAddTasks ? (
            <div className="slide-over__add" data-open={quickOpen ? "true" : undefined}>
              <AddTasksButton open={quickOpen} block onClick={openComposer} />
            </div>
          ) : null}
        </div>

        {/* One flow below 60rem (the two columns are `display: contents` there, so the reading
            order is unchanged), a 38/62 grid of two independently scrolling columns above it. */}
        <div
          className="slide-over__body flex-1 overflow-y-auto overscroll-contain wide:overflow-hidden"
          data-mobile-page={mobilePage}
        >
          <div
            role="group"
            aria-label={tr("Panel section")}
            data-testid="slide-over-pages"
            className="slide-over__pages"
          >
            {(
              [
                ["summary", tr("Summary")],
                ["work", tr("Work")],
              ] as const
            ).map(([page, label]) => (
              <button
                key={page}
                type="button"
                aria-pressed={mobilePage === page}
                onClick={() => setMobilePage(page)}
                className="slide-over__page-btn"
              >
                {label}
              </button>
            ))}
          </div>

          {/* Identity: what the project is, what it is tied to, what was reported, what was noted,
              and last, folded, how its node looks. Sections are divided by a rule
              (`slide-over.css`), never boxed: the panel is the one card. */}
          <div className="slide-over__col slide-over__col--left" data-testid="slide-over-left">
            {/* Where the project is and what is next (ADR-0021 D6). */}
            {project.phase ? (
              // Siblings, so the two keys differ: a shared one made React duplicate or drop a section
              // when the panel went from one project to another.
              <PhaseCard
                key={`phase:${project.id}`}
                projectId={project.id}
                phase={project.phase}
                phaseNote={project.phase_note ?? null}
                phaseUpdatedAt={project.phase_updated_at ?? null}
                phaseUpdatedBy={project.phase_updated_by ?? null}
              />
            ) : null}

            <ProjectNotes
              contextMd={notes.context_md}
              goalsMd={notes.goals_md}
              pending={notesBusy}
              readOnly={!access.lead}
              onSave={handleNotes}
            />

            {/* ADR-0027 — who the project involves, and the conversations with them. */}
            {access.clients === "none" ? (
              <ClosedPart part="clients" />
            ) : (
              <ProjectCrm key={`crm:${project.id}`} projectId={project.id} />
            )}

            {access.money === "none" ? (
              <ClosedPart part="money" />
            ) : (
              <ProjectMoney
                key={`money:${project.id}`}
                projectId={project.id}
                reports={
                  <ReportsTab
                    money
                    projectId={project.id}
                    agents={agents}
                    taskTitles={new Map(optimisticTasks.map((task) => [task.id, task.title]))}
                    onOpenTask={(taskId) => onSelectTask(taskId)}
                  />
                }
              />
            )}

            <ProjectAccess key={`access:${project.id}`} projectId={project.id} />

            {/* Floating tags this project belongs to, and the boards that group several projects under one
                title card. The owner files projects; the others see the tags on the canvas. */}
            {owner ? (
              <>
                <TagPicker projectId={project.id} tags={tags} projectTags={projectTags} />
                <BoardPicker projectId={project.id} boards={boards} boardProjects={boardProjects} />
              </>
            ) : null}

            {access.docs === "none" ? (
              <ClosedPart part="docs" />
            ) : (
              <>
                {/* The GitHub repos delegated tasks can be pinned to (ADR-0017). */}
                <ProjectRepos projectId={project.id} />

                {/* Related repos and sites (ADR-0008 §3). Loads its own rows. */}
                <ProjectLinks projectId={project.id} />

                {/* ADR-0021 D6 — the reports, versioned: in the identity column, listed without a click. */}
                <section
                  aria-labelledby="slide-over-reports-title"
                  data-testid="slide-over-reports"
                  className="space-y-2"
                >
                  <SectionLabel as="h3" id="slide-over-reports-title">
                    {tr("Reports")}
                  </SectionLabel>
                  <ReportsTab
                    key={project.id}
                    projectId={project.id}
                    agents={agents}
                    taskTitles={new Map(optimisticTasks.map((task) => [task.id, task.title]))}
                    onOpenTask={(taskId) => onSelectTask(taskId)}
                  />
                </section>

                {/* Timestamped notes with categories, tags and dictation (docs/01 §9.10). */}
                <NotesPanel projectId={project.id} />
              </>
            )}

            {/* How the node is painted on the canvas is configuration, not content:
                the cover, active/paused, the cover opacity and "repor tamanho"
                sit last and folded. A native <details>, so the open state is announced. */}
            {owner ? (
              <details className="slide-over__appearance" data-testid="node-appearance">
                <summary className="slide-over__appearance-summary control-sm text-text hover:text-teal focus-visible:ring-teal inline-flex cursor-pointer items-center gap-2 rounded-control text-sm font-medium outline-none focus-visible:ring-2">
                  <span aria-hidden="true" className="slide-over__appearance-caret">
                    ▸
                  </span>
                  {tr("Node appearance")}
                </summary>
                <div className="mt-3 space-y-5">
                  {/* The cover the canvas node paints as its texture. */}
                  <CoverUpload projectId={project.id} coverThumbPath={project.cover_thumb_path} />

                  {/* Active/pausado, cover opacity, and "repor tamanho" when a manual
                    size is stored. */}
                  <NodeStyleControls
                    kind="project"
                    id={project.id}
                    status={project.status}
                    coverOpacity={project.cover_opacity}
                    // `typeof … === "number"` rather than `!== null`: a row read before the
                    // 20260917000025 migration is applied has no `node_size` at all (undefined).
                    hasSizeOverride={typeof project.node_size === "number"}
                    hasCover={project.cover_thumb_path !== null || project.cover_path !== null}
                  />
                </div>
              </details>
            ) : null}
          </div>

          {/* The work: the one task list (the owner + agents), its composer and its numbers. */}
          <section
            aria-labelledby={access.work === "none" ? undefined : "slide-over-tasks-title"}
            className="slide-over__col slide-over__col--right"
            data-testid="slide-over-right"
          >
            {access.work === "none" ? (
              <ClosedPart part="work" />
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h3 id="slide-over-tasks-title" className="text-text text-base font-semibold">
                    {tr("Tasks")}
                  </h3>
                  {counts.length === 0 ? null : (
                    <p
                      data-testid="slide-over-counts"
                      className="text-text-muted flex flex-wrap gap-x-4 gap-y-1 text-sm"
                    >
                      {counts.map((count) => (
                        <span key={count.key} data-count={count.key}>
                          <span className={cx("font-semibold tabular-nums", count.tone)}>
                            {count.value}
                          </span>{" "}
                          {count.label(count.value)}
                        </span>
                      ))}
                    </p>
                  )}
                </div>

                {/* One add-task entry point: "Adicionar tarefas" in the header
                  opens the multi-add composer here. Editing uses `TaskForm` from the detail. */}
                {quickOpen ? (
                  <QuickAddTasks
                    agents={assignable(viewer, agents)}
                    pending={quickBusy}
                    onSubmit={handleQuickCreate}
                    onClose={() => setQuickOpen(false)}
                  />
                ) : null}

                {error === null ? null : (
                  <p role="alert" className="text-terracotta text-sm">
                    {error}
                  </p>
                )}

                <TaskList
                  tasks={optimisticTasks}
                  agents={agents}
                  actions={actions}
                  selectedTaskId={selectedTaskId}
                  onSelectTask={onSelectTask}
                  busyTaskIds={busyTasks}
                  mayAdd={mayAddTasks}
                  // An empty project offers the same action as its empty state.
                  emptyAction={
                    quickOpen || !mayAddTasks ? null : (
                      <AddTasksButton
                        open={quickOpen}
                        testId="add-tasks-empty"
                        onClick={() => setQuickOpen(true)}
                      />
                    )
                  }
                />
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* URL plumbing                                                                */
/* -------------------------------------------------------------------------- */

export interface SlideOverProps {
  snapshot: GraphSnapshot;
  agents: readonly AgentOption[];
}

export function SlideOver({ snapshot, agents }: SlideOverProps) {
  const searchParams = useSearchParams();

  const projectId = searchParams.get(PROJECT_PARAM);
  const taskId = searchParams.get(TASK_PARAM);

  const setParams = useCallback(
    (next: { project?: string | null; task?: string | null }): void => {
      const params = new URLSearchParams(searchParams.toString());

      if (next.project !== undefined) {
        if (next.project === null) params.delete(PROJECT_PARAM);
        else params.set(PROJECT_PARAM, next.project);
      }
      if (next.task !== undefined) {
        if (next.task === null) params.delete(TASK_PARAM);
        else params.set(TASK_PARAM, next.task);
      }

      const query = params.toString();
      replaceUrl(homeUrl(query));
    },
    [searchParams],
  );

  const handleClose = useCallback(() => setParams({ project: null, task: null }), [setParams]);

  const handleSelectTask = useCallback(
    (nextTaskId: string | null) => setParams({ task: nextTaskId }),
    [setParams],
  );

  const project = useMemo(
    () =>
      projectId === null
        ? null
        : (snapshot.projects.find((candidate) => candidate.id === projectId) ?? null),
    [projectId, snapshot.projects],
  );

  const tasks = useMemo(
    () => snapshot.tasks.filter((task) => task.project_id === projectId),
    [projectId, snapshot.tasks],
  );

  if (projectId === null) return null;

  // A stale deep link (archived or deleted project) still gets a way out.
  if (project === null) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr("Project not found")}
        data-testid="slide-over"
        className="slide-over slide-over--plain panel fixed inset-0 z-40 flex flex-col items-start gap-3 sm:top-14 sm:right-0 sm:bottom-0 sm:left-auto sm:w-[440px] sm:rounded-l-panel"
      >
        <div className="flex w-full items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="text-text text-base font-semibold">{tr("Project not found.")}</h2>
            <p className="text-text-muted text-sm">
              {tr(
                "It was archived or deleted, or the link is wrong. Close the panel and pick another project on the canvas or in the list.",
              )}
            </p>
          </div>
          <CloseIconButton onClick={handleClose} />
        </div>
      </div>
    );
  }

  return (
    <SlideOverPanel
      project={project}
      tags={snapshot.tags}
      projectTags={snapshot.projectTags}
      boards={snapshot.boards}
      boardProjects={snapshot.boardProjects}
      tasks={tasks}
      stats={snapshot.stats[projectId]}
      agents={agents}
      selectedTaskId={taskId}
      onSelectTask={handleSelectTask}
      onClose={handleClose}
    />
  );
}
