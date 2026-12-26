"use client";

/**
 * The inbox drawer (docs/03 §5: "Inbox drawer for tasks without a project
 * (`project_id null`), count badge").
 *
 * `tasks` is the full snapshot, not a pre-filtered list — filtering to unfiled tasks happens
 * here, the same way `TaskList` filters to root tasks — so the drawer stays correct if a
 * caller ever hands it the whole `GraphSnapshot.tasks` instead of a pre-trimmed slice.
 *
 * Filing a task is optimistic: the row disappears from the list the moment "Mover para
 * projeto…" is pressed. This is deliberately a plain `filedIds` set rather than `useOptimistic`
 * — `useOptimistic`'s override only lasts for the pending transition and reverts to the base
 * `tasks` prop once the action settles, which would snap a successfully-filed row back into
 * view here (this component has no live snapshot of its own to converge on afterwards, unlike
 * the slide-over's `useLiveGraph`-backed panel). `filedIds` instead stays removed on success
 * and only reverts on failure, surfaced as an inline error.
 */
import { tr } from "@/i18n/work";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createTask } from "@/actions/tasks";
import { TaskApprovals } from "@/components/approvals";
import { Portal } from "@/components/portal";
import { useEscapeOverlay } from "@/components/overlay-stack";
import { useToast } from "@/components/shell/Toaster";
import { fileTaskIntoProject } from "@/actions/projects";
import {
  BUTTON,
  BUTTON_PRIMARY,
  EmptyState,
  FIELD,
  FIELD_LABEL,
  FOCUS_RING,
} from "@/components/ui";
import { TaskItem } from "@/components/tasks";
import { assigneeName } from "@/components/tasks/assignee-name";
import type { ProjectRow } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { sortByAbsoluteUrgency, type TaskRow } from "@/lib/tasks/sort";
import { takeNewTaskAsk } from "./new-task";
import "./inbox-drawer.css";

export interface InboxDrawerProps {
  tasks: readonly TaskRow[];
  projects: readonly ProjectRow[];
  onClose: () => void;
  /** The agent list, so a row names its assignee ("para Hermes Dev"), as the list does. */
  agents?: readonly { readonly id: string; readonly name: string }[];
  /**
   * Open on this task: its row is scrolled into view and its "Projeto para…" select
   * focused (the one thing an unfiled task is waiting for). Found by id (`data-task-id`), so two
   * tasks with the same title cannot be confused. A task no longer in the inbox (filed, archived
   * or deleted since the link was drawn) gets a sentence saying so instead of a silent drawer.
   */
  focusTaskId?: string | null;
  /** Called once the asked task has been focused (or found missing), so the ask is spent. */
  onFocused?: () => void;
}

/** The "Projeto para…" select of the row for `taskId`, inside the drawer `root`. */
function rowSelect(root: HTMLElement, taskId: string): HTMLSelectElement | null {
  // Compared, not built into a selector: an id is a uuid, but nothing here relies on that.
  const row = [...root.querySelectorAll<HTMLElement>("[data-task-id]")].find(
    (element) => element.dataset.taskId === taskId,
  );
  return row?.querySelector("select") ?? null;
}

/** Scroll the asked row into view and focus its select; `false` when the row is not there. */
function focusRow(root: HTMLElement, taskId: string): boolean {
  const select = rowSelect(root, taskId);
  if (select === null) return false;
  const row = select.closest("li");
  // (jsdom has no `scrollIntoView`, hence the guard.)
  if (row !== null && typeof row.scrollIntoView === "function") {
    row.scrollIntoView({ block: "center" });
  }
  select.focus({ preventScroll: true });
  return true;
}

const NO_AGENTS: NonNullable<InboxDrawerProps["agents"]> = [];

const MISSING_TASK = tr(
  "That task is no longer in triage: it was moved to a project, archived or deleted.",
);

/**
 * How long after the drawer is in the page the sentence goes into the live region. A region
 * that is created already holding its text is often not announced; one that exists empty and is
 * filled a moment later is.
 */
const ANNOUNCE_DELAY_MS = 150;

/** Icon-only close control for the drawer header — see `SlideOver.tsx`'s `CloseIconButton`. */
const CLOSE_BUTTON = `text-text-muted hover:text-teal touch-hit inline-flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] transition-colors pointer-coarse:size-11 ${FOCUS_RING}`;

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function InboxDrawer({
  tasks,
  projects,
  onClose,
  agents = NO_AGENTS,
  focusTaskId = null,
  onFocused,
}: InboxDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const [selection, setSelection] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [isPending, startTransition] = useTransition();
  const toast = useToast();

  const [filedIds, setFiledIds] = useState<ReadonlySet<string>>(new Set());

  const unfiled = useMemo(
    () =>
      sortByAbsoluteUrgency(
        tasks.filter((task) => task.project_id === null && !filedIds.has(task.id)),
      ),
    [tasks, filedIds],
  );

  // `Esc` closes from anywhere while the drawer is open, matching the slide-over (docs/03 §5).
  // Only the top-most overlay reacts.
  useEscapeOverlay(onClose);

  // The asked task, when it is not (or no longer) an unfiled task here.
  const missing =
    focusTaskId !== null && !unfiled.some((task) => task.id === focusTaskId) ? focusTaskId : null;

  // Set by the callback ref below once the drawer (and its empty live region) is in the page.
  const [drawerInPage, setDrawerInPage] = useState(false);
  const [announcedMissing, setAnnouncedMissing] = useState<string | null>(null);

  // Read by the callback ref below, which must keep one identity (a new one would re-run it).
  const askRef = useRef({ focusTaskId, onFocused });
  useEffect(() => {
    askRef.current = { focusTaskId, onFocused };
  });

  // Move focus into the drawer on open: onto the asked task's select when there is one, else the
  // drawer itself. A callback ref rather than an effect: `Portal` only renders its
  // children after *its own* mount effect, so on this component's first commit the drawer does
  // not exist yet and an effect would find `null`. When the ref runs, the rows are in the DOM.
  const attachDrawer = useCallback((node: HTMLElement | null): void => {
    drawerRef.current = node;
    setDrawerInPage(node !== null);
    if (node === null) return;
    const { focusTaskId: asked, onFocused: spent } = askRef.current;
    if (takeNewTaskAsk()) node.querySelector<HTMLInputElement>("[data-new-task]")?.focus();
    else if (asked !== null && focusRow(node, asked)) spent?.();
    else node.focus();
  }, []);

  // The live region below mounts with the drawer, empty; the sentence goes in a moment
  // after, so a screen reader announces it (focus lands on the drawer itself, with nothing to say
  // why). Keyed by the missing id, so a later ask that is also missing is announced again.
  useEffect(() => {
    if (!drawerInPage || missing === null) return;
    const timer = window.setTimeout(() => setAnnouncedMissing(missing), ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [drawerInPage, missing]);

  // A later ask while the drawer is already open (the ref above only runs once).
  useEffect(() => {
    const node = drawerRef.current;
    if (node === null || focusTaskId === null) return;
    if (focusRow(node, focusTaskId)) onFocused?.();
    // `missing` turns null when the asked task arrives late (a Realtime catch-up): try again.
  }, [focusTaskId, onFocused, missing]);

  // `aria-modal` promises a trap; without it Tab escapes into the page behind.
  function handleKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.key !== "Tab") return;
    const node = drawerRef.current;
    if (node === null) return;

    const focusable = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;

    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleFile(taskId: string): void {
    const projectId = selection[taskId];
    if (projectId === undefined || projectId.length === 0) {
      setError(tr("Choose a project before moving the task."));
      return;
    }
    setError(null);
    setFiledIds((current) => new Set(current).add(taskId));
    startTransition(async () => {
      const result = await safeAction(() => fileTaskIntoProject(taskId, projectId));
      if (!result.ok) {
        setError(result.error.message);
        // Revert: the write failed, so the task belongs back in the inbox.
        setFiledIds((current) => {
          const next = new Set(current);
          next.delete(taskId);
          return next;
        });
      } else {
        toast.success(tr("Task moved to the project."));
      }
    });
  }

  function handleCreate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed.length === 0) return;

    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => createTask({ title: trimmed }));
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setTitle("");
      toast.success(tr("Task created."));
    });
  }

  return (
    <Portal>
      <div
        ref={attachDrawer}
        role="dialog"
        aria-modal="true"
        aria-label={tr("Triage")}
        tabIndex={-1}
        data-testid="inbox-drawer"
        onKeyDown={handleKeyDown}
        className="inbox-drawer panel border-border shadow-glass fixed inset-x-0 bottom-0 z-40 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-[var(--radius-panel)] border-t sm:inset-y-0 sm:right-auto sm:left-0 sm:max-h-none sm:w-[380px] sm:rounded-r-[var(--radius-panel)] sm:rounded-tl-none sm:border-t-0 sm:border-r"
      >
        {/* Pinned: the drawer can be 85 dvh of a phone screen, so "Fechar" must not scroll away. */}
        <div className="inbox-drawer__header">
          <h2 className="text-text text-base font-semibold">
            {tr("Triage")}{" "}
            <span className="text-text-muted text-data font-normal tabular-nums">
              {unfiled.length}
            </span>
          </h2>
          <button
            type="button"
            className={CLOSE_BUTTON}
            aria-label={tr("Close")}
            title={tr("Close")}
            onClick={onClose}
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
        </div>

        <div className="inbox-drawer__body flex-1 overflow-y-auto overscroll-contain">
          <form
            onSubmit={handleCreate}
            className="border-border space-y-2 rounded-[var(--radius-panel)] border p-3"
          >
            <label className={FIELD_LABEL} htmlFor="inbox-new-task-title">
              {tr("New task for triage")}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="inbox-new-task-title"
                className={FIELD}
                data-new-task
                value={title}
                maxLength={200}
                placeholder={tr("Task title")}
                autoComplete="off"
                onChange={(event) => setTitle(event.target.value)}
              />
              <button
                type="submit"
                className={BUTTON_PRIMARY}
                disabled={isPending || title.trim().length === 0}
              >
                {tr("Add")}
              </button>
            </div>
          </form>

          {error === null ? null : (
            <p role="alert" className="text-terracotta text-sm">
              {error}
            </p>
          )}

          {/* Always in the drawer (sr-only, so it takes no room), empty until the asked
              task is known to be missing; the line below is what the eye reads. */}
          <p role="status" className="sr-only" data-testid="inbox-status">
            {missing !== null && announcedMissing === missing ? MISSING_TASK : ""}
          </p>
          {missing === null ? null : (
            <p
              aria-hidden="true"
              data-testid="inbox-missing-task"
              className="text-text-muted text-sm"
            >
              {MISSING_TASK}
            </p>
          )}

          {unfiled.length === 0 ? (
            <EmptyState
              data-testid="inbox-empty"
              title={tr("Nothing to triage")}
              description={tr(
                "Tasks without a project, such as those arriving by webhook, show up here. Type a title above to create the first one.",
              )}
            />
          ) : (
            <ul className="space-y-3" data-testid="inbox-list">
              {unfiled.map((task) => (
                // One card per task: the row and the "move to a project" controls that act
                // on it sit inside the same border (they used to float between two cards), and the
                // row leaves out the "Por triar" pill this whole drawer already stands for.
                <li
                  key={task.id}
                  data-testid="inbox-item"
                  data-task-id={task.id}
                  className="border-border bg-bg-elev/60 rounded-panel space-y-1 border p-1.5"
                >
                  <TaskItem
                    task={task}
                    variant="compact"
                    surface="row"
                    completeToggle
                    showCreator
                    contextStatus="inbox"
                    assigneeName={assigneeName(agents, task)}
                  />
                  {task.is_ai_blocker ? (
                    <TaskApprovals
                      taskId={task.id}
                      context={task.description_md}
                      className="space-y-2 px-1 pb-2"
                    />
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 px-1 pb-1">
                    <select
                      className={`${FIELD} min-w-0 flex-1`}
                      aria-label={tr('Project for "{title}"', { title: task.title })}
                      value={selection[task.id] ?? ""}
                      onChange={(event) =>
                        setSelection((current) => ({ ...current, [task.id]: event.target.value }))
                      }
                    >
                      <option value="">{tr("Project…")}</option>
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={BUTTON}
                      disabled={isPending}
                      onClick={() => handleFile(task.id)}
                    >
                      {tr("Move to project…")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Portal>
  );
}
