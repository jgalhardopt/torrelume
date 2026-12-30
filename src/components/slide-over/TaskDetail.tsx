"use client";

/**
 * The expanded pane for one task, opened from the list (and deep-linkable as
 * `?project=<id>&task=<id>`, which is where the monitor's Telegram fallback points).
 *
 * It holds no server state of its own: every mutation goes out through the `TaskActions`
 * callbacks the panel owns, so the optimistic list and the error line stay in one place.
 *
 * One level of container. The detail draws no card of its own: it sits
 * inside the open row's box (`TaskList`), and Resultado, Subtarefas, Estado, Delegação and Anexos
 * are sections divided by a rule. Meta (priority, HITL) is plain text; the status is the only
 * pill, on the row above.
 */
import { tr } from "@/i18n/work";
import { useViewer } from "@/components/people/viewer-context";
import { accessTo, assignable, mayChangeTask } from "@/lib/people/viewer";
import Link from "next/link";
import { useEffect, useId, useState, useTransition, type FormEvent } from "react";
import { archiveTask, unarchiveTask } from "@/actions/archive";
import { acceptTaskText } from "@/actions/tasks";
import { listProjectRepos, type ProjectRepoRow } from "@/actions/project-repos";
import { TaskApprovals } from "@/components/approvals";
import { AttachmentsPanel } from "@/components/attachments";
import { useToast } from "@/components/shell/Toaster";
import {
  AiStateChip,
  aiTaskState,
  DelegateButton,
  HitlBadge,
  ResultPanel,
  TaskItem,
} from "@/components/tasks";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD,
  FIELD_LABEL,
  MetaGroup,
  SectionLabel,
} from "@/components/ui";
import { formatArchivedAt } from "@/components/tasks/ArchiveBadge";
import { assigneeName } from "@/components/tasks/assignee-name";
import { writableTaskStatusValues, type WritableTaskStatus } from "@/lib/contracts/common";
import { AGENT_WORK_STATE_LABEL } from "@/lib/format";
import { Markdown } from "@/lib/markdown";
import { safeAction } from "@/lib/safe-action";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/tasks/labels";
import type { TaskRow } from "@/lib/tasks/sort";
import { TaskForm } from "./TaskForm";
import type { AgentOption, TaskActions, TaskFormValues } from "./types";

/** A section of the detail: a rule above it, space around it (never a card). */
const SECTION = "border-border space-y-2 border-t pt-4";

/** docs/01 §3 — a task stops counting as work once it is done or cancelled; delegation. */
const CLOSED: ReadonlySet<TaskRow["status"]> = new Set<TaskRow["status"]>(["done", "cancelled"]);

export interface TaskDetailProps {
  task: TaskRow;
  subtasks: readonly TaskRow[];
  agents: readonly AgentOption[];
  actions: TaskActions;
  pending?: boolean;
}

export function TaskDetail({ task, subtasks, agents, actions, pending = false }: TaskDetailProps) {
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiving, startArchive] = useTransition();
  /** The project's linked repos, for the edit form and the delegate selector. */
  const [repos, setRepos] = useState<readonly ProjectRepoRow[]>([]);
  const ids = useId();
  const toast = useToast();
  const viewer = useViewer();
  const owner = viewer.role === "owner";
  const mayChange = mayChangeTask(viewer, task);

  useEffect(() => {
    let live = true;
    // Wrapped rather than called straight from the effect body: a synchronous setState
    // there is a cascading render (`react-hooks/set-state-in-effect`).
    void (async () => {
      const projectId = task.project_id;
      // Which repository a task works in is for agents, so for the owner.
      if (projectId === null || !owner) {
        if (live) setRepos([]);
        return;
      }
      const result = await safeAction(() => listProjectRepos(projectId));
      if (live && result.ok) setRepos(result.repos);
    })();
    return () => {
      live = false;
    };
  }, [task.project_id, owner]);

  /**
   * Archive and restore go straight to `@/actions/archive` rather than through the
   * panel's `TaskActions`: neither changes a field the optimistic list tracks, and both are
   * followed by `revalidatePath('/')`, which is what refreshes the snapshot.
   */
  const runArchive = (
    action: (id: string) => Promise<{ ok: boolean; error?: { message: string } }>,
    successMessage: string,
  ) =>
    // Awaited inside the transition, so the button stays disabled until the server answers.
    startArchive(async () => {
      setArchiveError(null);
      const result = await safeAction(() => action(task.id));
      if (!result.ok) setArchiveError(result.error?.message ?? tr("Could not archive."));
      else toast.success(successMessage);
    });

  function handleEdit(values: Partial<TaskFormValues>): void {
    // The form submits only the fields the user touched, so an agent edit that landed
    // while the form was open is not overwritten with the stale snapshot.
    const patch = {
      ...(values.title !== undefined ? { title: values.title } : {}),
      ...(values.description_md !== undefined ? { description_md: values.description_md } : {}),
      ...(values.priority !== undefined ? { priority: values.priority } : {}),
      ...(values.deadline_at !== undefined ? { deadline_at: values.deadline_at } : {}),
      ...(values.assignee_id !== undefined ? { assignee_id: values.assignee_id } : {}),
      ...(values.is_ai_blocker !== undefined ? { is_ai_blocker: values.is_ai_blocker } : {}),
      ...(values.repo_id !== undefined ? { repo_id: values.repo_id } : {}),
    };
    if (Object.keys(patch).length > 0) actions.update(task.id, patch);
    setEditing(false);
  }

  function handleSubtask(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const title = subtaskTitle.trim();
    if (title.length === 0) return;

    actions.addSubtask(task.id, {
      title,
      description_md: "",
      priority: task.priority,
      deadline_at: null,
      assignee_id: task.assignee_id,
      is_ai_blocker: false,
    });
    setSubtaskTitle("");
  }

  const archivedOn = formatArchivedAt(task.archived_at);

  return (
    <section
      data-testid="task-detail"
      aria-label={tr("Details: {title}", { title: task.title })}
      className="space-y-4 pt-1"
    >
      {task.archived_at === null ? null : (
        <div
          data-testid="task-archived-banner"
          className="text-text-muted flex flex-wrap items-center gap-x-3 gap-y-2 text-sm"
        >
          <span>
            {archivedOn === null
              ? tr("Archived.")
              : tr("Archived on {archivedOn}.", { archivedOn })}{" "}
            {tr("The attached files were removed.")}
          </span>
          {owner ? (
            <button
              type="button"
              className={BUTTON}
              disabled={archiving}
              onClick={() => runArchive(unarchiveTask, tr("Task restored."))}
            >
              {tr("Restore")}
            </button>
          ) : null}
        </div>
      )}

      {owner && task.edited_by ? (
        <ColleagueText
          name={viewer.names?.[task.edited_by] ?? tr("A colleague")}
          accept={() => safeAction(() => acceptTaskText(task.id, task.updated_at))}
        />
      ) : null}

      {archiveError === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {archiveError}
        </p>
      )}

      {editing ? (
        <TaskForm
          mode="edit"
          agents={assignable(viewer, agents)}
          repos={repos}
          pending={pending}
          initial={{
            title: task.title,
            description_md: task.description_md,
            priority: task.priority,
            deadline_at: task.deadline_at,
            assignee_id: task.assignee_id,
            is_ai_blocker: task.is_ai_blocker,
            repo_id: task.repo_id,
          }}
          onSubmit={handleEdit}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="space-y-3">
          <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <MetaGroup>
              <span>
                {tr("Priority")} {PRIORITY_LABEL[task.priority].toLowerCase()}
              </span>
              {/* docs/03 §3–4: AI work state, AI tasks only — and only when it says
                  something the status pill on the row does not ("Na fila" for "A fazer"); an
                  "Em curso" under "Em curso" was a second pill saying the same thing. */}
              {task.assignee_type === "ai" &&
              !task.is_ai_blocker &&
              AGENT_WORK_STATE_LABEL[aiTaskState(task)] !== STATUS_LABEL[task.status] ? (
                <AiStateChip task={task} />
              ) : null}
              {task.is_ai_blocker ? <HitlBadge variant="blocker" /> : null}
            </MetaGroup>
            {mayChange ? (
              <button type="button" className={BUTTON_QUIET} onClick={() => setEditing(true)}>
                {tr("Edit")}
              </button>
            ) : null}
          </header>
          {!mayChange && accessTo(viewer, task.project_id).work === "write" ? (
            <p className="text-text-muted text-sm" data-testid="task-held">
              {tr("An agent has this task. Until it is done, only {owner} can change it.")}
            </p>
          ) : null}

          <Markdown
            source={task.description_md}
            // A colleague chooses a link's words: say where it goes.
            linkHosts={task.edited_by !== null}
            empty={
              <p className="text-text-muted text-sm">
                {mayChange
                  ? tr("No description. Use Edit to say what needs to be done.")
                  : tr("No description.")}
              </p>
            }
          />
        </div>
      )}

      {/* Decided here too: the question itself, or the task an agent stopped on to ask it. */}
      {owner && (task.is_ai_blocker || task.status === "blocked") ? (
        <TaskApprovals key={task.id} taskId={task.id} className={SECTION} />
      ) : null}

      {task.assignee_type === "ai" && !editing ? (
        <ResultPanel
          className={SECTION}
          resultMd={task.result_md}
          completedAt={task.completed_at}
          externalRef={task.external_ref}
        />
      ) : null}

      {/* Subtasks sit directly under the description, not at the bottom of the pane. */}
      <section className={SECTION} aria-labelledby={`${ids}-subtasks`}>
        <SectionLabel as="h4" id={`${ids}-subtasks`}>
          {tr("Subtasks ({count})", { count: subtasks.length })}
        </SectionLabel>

        {subtasks.length === 0 ? (
          <p className="text-text-muted text-sm">
            {mayChange
              ? tr("No subtasks. Break the task into steps with the field below.")
              : tr("No subtasks.")}
          </p>
        ) : (
          // docs/03 §4 — "subtasks indented 16 px with a thin left rail". Flat rows, no cards.
          <ul className="border-border divide-border/70 ml-4 divide-y border-l pl-2">
            {subtasks.map((subtask) => (
              <li key={subtask.id}>
                <TaskItem
                  task={subtask}
                  variant="compact"
                  surface="row"
                  completeToggle={mayChangeTask(viewer, subtask)}
                  showCreator
                  assigneeName={assigneeName(agents, subtask)}
                  onToggleComplete={() =>
                    actions.setStatus(subtask.id, subtask.status === "done" ? "todo" : "done")
                  }
                />
              </li>
            ))}
          </ul>
        )}

        {mayChange ? (
          <form onSubmit={handleSubtask} aria-label={tr("New subtask")} className="flex gap-2">
            <input
              className={FIELD}
              aria-label={tr("Subtask title")}
              placeholder={tr("New subtask")}
              value={subtaskTitle}
              maxLength={200}
              onChange={(event) => setSubtaskTitle(event.target.value)}
            />
            <button type="submit" className={BUTTON_PRIMARY} disabled={pending}>
              {tr("Add", undefined, "attach")}
            </button>
          </form>
        ) : null}
      </section>

      <div className={cx(SECTION, "flex flex-wrap items-end gap-x-4 gap-y-3")}>
        <div className="min-w-[12rem] flex-1">
          <label className={FIELD_LABEL} htmlFor={`${ids}-status`}>
            {tr("Status")}
          </label>
          <select
            id={`${ids}-status`}
            className={FIELD}
            value={task.status}
            disabled={pending || !mayChange}
            onChange={(event) =>
              actions.setStatus(task.id, event.target.value as WritableTaskStatus)
            }
          >
            {/* `inbox` is assigned by torrelume itself (docs/02 §2), so it is never offered here. */}
            {task.status === "inbox" ? <option value="inbox">{STATUS_LABEL.inbox}</option> : null}
            {writableTaskStatusValues.map((status) => (
              <option key={status} value={status}>
                {STATUS_LABEL[status]}
              </option>
            ))}
          </select>
        </div>

        {/* A closed task can leave the panel now instead of after 7 days. */}
        {!owner || task.archived_at !== null || !CLOSED.has(task.status) ? null : (
          <button
            type="button"
            data-testid="task-archive-now"
            className={BUTTON}
            disabled={archiving}
            title={tr("Archiving deletes the files attached to this task")}
            onClick={() => runArchive(archiveTask, tr("Task archived."))}
          >
            {tr("Archive now")}
          </button>
        )}

        {/* The agenda's "Novo evento", prefilled with this task (title, project, link). */}
        {!owner || task.archived_at !== null ? null : (
          <Link href={`/calendario?task=${task.id}`} data-testid="task-schedule" className={BUTTON}>
            {tr("Add to calendar")}
          </Link>
        )}
      </div>
      {!owner || task.archived_at !== null || !CLOSED.has(task.status) ? null : (
        <p className="text-text-muted -mt-2 text-xs">
          {tr("Archiving removes the attached files.")}
        </p>
      )}

      {!owner || CLOSED.has(task.status) ? null : (
        <section className={SECTION} aria-labelledby={`${ids}-delegate`}>
          <SectionLabel as="h4" id={`${ids}-delegate`}>
            {tr("Delegation")}
          </SectionLabel>
          <DelegateButton task={task} agents={agents} />
        </section>
      )}

      {/* Images, files and links on this task (ADR-0008 §4). Loads its own rows. */}
      <div className={SECTION}>
        <AttachmentsPanel taskId={task.id} mayAdd={mayChange} />
      </div>

      {mayChange ? (
        <div className="border-border flex flex-wrap items-center gap-2 border-t pt-4">
          {confirmingDelete ? (
            <>
              <button
                type="button"
                className={BUTTON_DANGER}
                disabled={pending}
                onClick={() => {
                  setConfirmingDelete(false);
                  actions.remove(task.id);
                }}
              >
                {tr("Confirm deletion")}
              </button>
              <button type="button" className={BUTTON} onClick={() => setConfirmingDelete(false)}>
                {tr("Cancel")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={BUTTON_QUIET}
              onClick={() => setConfirmingDelete(true)}
            >
              {tr("Delete")}
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}

/**
 * A task that carries somebody else's words (ADR-0032 D7). The owner's own agents leave it alone, because they
 * take its text for orders; the owner reads it and lets them, or rewrites the description.
 */
function ColleagueText({
  name,
  accept,
}: {
  readonly name: string;
  readonly accept: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>;
}) {
  const toast = useToast();
  const [accepting, startAccept] = useTransition();
  return (
    <div
      data-testid="colleague-text"
      className="border-border flex flex-wrap items-center gap-x-3 gap-y-2 border-l-2 pl-3"
    >
      <p className="text-text-muted min-w-0 flex-1 basis-56 text-sm">
        {tr(
          "{name} wrote this task, changed its text or assigned it. Your agents leave it alone until you accept the text or rewrite the description.",
          { name },
        )}
      </p>
      <button
        type="button"
        className={BUTTON}
        disabled={accepting}
        onClick={() =>
          startAccept(async () => {
            const result = await accept();
            if (result.ok) toast.success(tr("Text accepted. Your agents may work on the task."));
            else toast.error(result.error.message);
          })
        }
      >
        {tr("Accept this text")}
      </button>
    </div>
  );
}
