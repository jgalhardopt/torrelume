"use client";

/**
 * Create/edit form for a task.
 *
 * Fields per the work package: title, description, priority, deadline, assignee (from the
 * `agents` list the panel passes down) and the HITL toggle. The form is uncontrolled from the
 * panel's point of view: it keeps its own draft, validates the one rule the database also
 * enforces (`char_length(title) between 1 and 200`) and hands back a `TaskFormValues`.
 * Persistence, optimism and error reporting all belong to the panel.
 */
import { tr } from "@/i18n/work";
import { useId, useState, type FormEvent } from "react";
import { AssigneePicker } from "@/components/tasks";
import { PRIORITY_LABEL } from "@/lib/tasks/labels";
import type { TaskRow } from "@/lib/tasks/sort";
import { BUTTON, BUTTON_PRIMARY, cx, FIELD, FIELD_LABEL as LABEL } from "@/components/ui";
import { fromLocalInput, toLocalInput } from "./datetime";
import type { AgentOption, TaskFormValues } from "./types";

const PRIORITIES: readonly TaskRow["priority"][] = ["urgent", "high", "medium", "low"];

const EMPTY: TaskFormValues = {
  title: "",
  description_md: "",
  priority: "medium",
  deadline_at: null,
  assignee_id: null,
  is_ai_blocker: false,
  repo_id: null,
};

/** The slice of `project_repos` the repo select needs (docs/01 §9.13). */
export type RepoOption = {
  readonly id: string;
  readonly repo_name: string;
  readonly ordinal: number;
};

export interface TaskFormProps {
  mode: "create" | "edit";
  agents: readonly AgentOption[];
  /** The project's linked repos. Empty/omitted hides the selector. */
  repos?: readonly RepoOption[];
  initial?: Partial<TaskFormValues>;
  pending?: boolean;
  submitLabel?: string;
  /** Create mode always hands back the whole form; edit mode hands back only the touched fields. */
  onSubmit: (values: Partial<TaskFormValues>) => void;
  onCancel?: () => void;
}

export function TaskForm({
  mode,
  agents,
  repos = [],
  initial,
  pending = false,
  submitLabel,
  onSubmit,
  onCancel,
}: TaskFormProps) {
  const [values, setValues] = useState<TaskFormValues>({ ...EMPTY, ...initial });
  /** In edit mode only fields the user actually touched are submitted. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const ids = useId();

  function patch(next: Partial<TaskFormValues>): void {
    setTouched((current) => {
      const nextSet = new Set(current);
      for (const key of Object.keys(next)) nextSet.add(key);
      return nextSet;
    });
    setValues((current) => ({ ...current, ...next }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const title = values.title.trim();

    if (title.length === 0) {
      setError(tr("The title is required."));
      return;
    }
    if (title.length > 200) {
      setError(tr("The title can be at most 200 characters."));
      return;
    }

    setError(null);
    if (mode === "edit") {
      // A diff, not a snapshot: fields seeded from a stale `initial` that the user
      // never touched are left out, so a Realtime/agent change made while the form was open
      // survives the save instead of being clobbered.
      const draft = { ...values, title };
      const next: Record<string, unknown> = {};
      for (const key of Object.keys(EMPTY) as (keyof TaskFormValues)[]) {
        if (touched.has(key)) next[key] = draft[key];
      }
      // Rewriting the description takes a colleague's mark off the task (ADR-0032 D7), so the title goes
      // with it as it was on screen: one that a colleague changed meanwhile was never read here.
      if (touched.has("description_md")) next.title = title;
      onSubmit(next as unknown as Partial<TaskFormValues>);
      return;
    }

    onSubmit({ ...values, title });
    setValues({ ...EMPTY, ...initial, title: "", description_md: "" });
  }

  return (
    <form
      onSubmit={handleSubmit}
      data-testid={`task-form-${mode}`}
      aria-label={mode === "create" ? tr("New task") : tr("Edit task")}
      // No border of its own: the form sits inside the open task's box.
      className="space-y-3"
    >
      <div>
        <label className={LABEL} htmlFor={`${ids}-title`}>
          {tr("Title")}
        </label>
        <input
          id={`${ids}-title`}
          className={FIELD}
          value={values.title}
          maxLength={200}
          autoComplete="off"
          onChange={(event) => patch({ title: event.target.value })}
        />
      </div>

      <div>
        <label className={LABEL} htmlFor={`${ids}-description`}>
          {tr("Description")}
        </label>
        <textarea
          id={`${ids}-description`}
          className={cx(FIELD, "min-h-20 resize-y")}
          value={values.description_md}
          onChange={(event) => patch({ description_md: event.target.value })}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor={`${ids}-priority`}>
            {tr("Priority")}
          </label>
          <select
            id={`${ids}-priority`}
            className={FIELD}
            value={values.priority}
            onChange={(event) => patch({ priority: event.target.value as TaskRow["priority"] })}
          >
            {PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={LABEL} htmlFor={`${ids}-deadline`}>
            {tr("Deadline")}
          </label>
          <input
            id={`${ids}-deadline`}
            type="datetime-local"
            className={FIELD}
            value={toLocalInput(values.deadline_at)}
            onChange={(event) => patch({ deadline_at: fromLocalInput(event.target.value) })}
          />
        </div>
      </div>

      <div>
        <label className={LABEL} htmlFor={`${ids}-assignee`}>
          {tr("Assignee", undefined, "field")}
        </label>
        <AssigneePicker
          id={`${ids}-assignee`}
          agents={agents}
          value={values.assignee_id}
          onChange={(assigneeId) => patch({ assignee_id: assigneeId })}
          allowUnassigned
        />
      </div>

      {/* Only shown once the project has linked a repo. "Nenhum" keeps the
          board default workdir (the torrelume repo) for this one task. */}
      {repos.length === 0 ? null : (
        <div>
          <label className={LABEL} htmlFor={`${ids}-repo`}>
            {tr("GitHub repository")}
          </label>
          <select
            id={`${ids}-repo`}
            className={FIELD}
            value={values.repo_id ?? ""}
            onChange={(event) =>
              patch({ repo_id: event.target.value === "" ? null : event.target.value })
            }
          >
            <option value="">{tr("None ({app} repo)")}</option>
            {repos.map((repo) => (
              <option key={repo.id} value={repo.id}>
                {repo.repo_name}
                {repo.ordinal === 1 ? tr(" (primary)") : ""}
              </option>
            ))}
          </select>
        </div>
      )}

      <label className="touch-hit text-text-muted flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="accent-terracotta size-4"
          checked={values.is_ai_blocker}
          onChange={(event) => patch({ is_ai_blocker: event.target.checked })}
        />
        <span>{tr("HITL: an agent is waiting for your decision on this task")}</span>
      </label>

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={pending}>
          {submitLabel ?? (mode === "create" ? tr("Create") : tr("Save"))}
        </button>
        {onCancel === undefined ? null : (
          <button type="button" className={BUTTON} onClick={onCancel}>
            {tr("Cancel")}
          </button>
        )}
      </div>
    </form>
  );
}
