"use client";

/**
 * The delegate/undelegate control for one task, calling the `src/actions/delegate.ts`
 * Server Actions directly (no parent-owned mutation callback — delegation is its own write,
 * distinct from the generic `TaskActions.update` the slide-over otherwise uses).
 *
 * Three visual states per the WP brief: pending is orange (the button already reads orange —
 * docs/03 "Terracotta/Orange = … AI at work" — and its label switches to "A delegar…"), success
 * is teal, the error text is terracotta (matching `TaskForm`'s existing validation error). When
 * the task is already delegated and running (`assignee_type: 'ai'`, `status: 'in_progress'`) the
 * whole control swaps to a single "Cancelar delegação" button instead of disabling itself with
 * no way out.
 */
import { tr } from "@/i18n/work";
import Link from "next/link";
import { useEffect, useId, useState, useTransition } from "react";
import { delegateTask, undelegateTask } from "@/actions/delegate";
import { listProjectRepos, type ProjectRepoRow } from "@/actions/project-repos";
import { useToast } from "@/components/shell/Toaster";
import type { Tables } from "@/lib/db/types";
import { BUTTON, cx, FIELD, FIELD_LABEL } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";
import { AssigneePicker, type AssigneeAgent } from "./AssigneePicker";

export type DelegateButtonTask = Pick<
  Tables<"tasks">,
  "id" | "assignee_type" | "status" | "project_id" | "repo_id"
>;

/** The kit's field label. */
const LABEL = FIELD_LABEL;
/**
 * The kit button in orange (docs/03: orange is AI at work): the same 36 px control, sentence
 * case, sans; the tone is the only difference from `BUTTON`.
 */
const BUTTON_DELEGATE = cx(
  "control inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border px-3 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
  "border-orange/60 bg-orange/10 text-orange hover:bg-orange/20",
  "outline-none focus-visible:ring-2 focus-visible:ring-orange focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
);

export interface DelegateButtonProps {
  task: DelegateButtonTask;
  agents: readonly AssigneeAgent[];
  className?: string;
}

export function DelegateButton({ task, agents, className }: DelegateButtonProps) {
  const aiAgents = agents.filter((agent) => agent.kind === "ai");
  const [chosenId, setAgentId] = useState<string | null>(null);
  /** With one agent there is nothing to choose; otherwise what the field shows is what is sent. */
  const agentId =
    aiAgents.find((agent) => agent.id === chosenId)?.id ??
    (aiAgents.length === 1 ? (aiAgents[0]?.id ?? null) : null);
  const [brief, setBrief] = useState("");
  /** The repo the card will be cut from. `null` = board default (torrelume repo). */
  const [repoId, setRepoId] = useState<string | null>(task.repo_id);
  const [repos, setRepos] = useState<readonly ProjectRepoRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [succeeded, setSucceeded] = useState(false);
  const [pending, startTransition] = useTransition();
  const ids = useId();
  const toast = useToast();

  const isDelegatedAndRunning = task.assignee_type === "ai" && task.status === "in_progress";

  useEffect(() => {
    if (task.project_id === null) return;
    const projectId = task.project_id;
    let live = true;
    void safeAction(() => listProjectRepos(projectId)).then((result) => {
      if (live && result.ok) setRepos(result.repos);
    });
    return () => {
      live = false;
    };
  }, [task.project_id]);

  function handleUndelegate(): void {
    setError(null);
    setSucceeded(false);
    startTransition(async () => {
      const result = await safeAction(() => undelegateTask(task.id));
      if (!result.ok) setError(result.error.message);
      else toast.success(tr("Delegation canceled."));
    });
  }

  if (isDelegatedAndRunning) {
    return (
      <div data-testid="delegate-button" className={className}>
        <button
          type="button"
          className={BUTTON}
          onClick={handleUndelegate}
          disabled={pending}
          aria-busy={pending}
        >
          {pending ? tr("Canceling…") : tr("Cancel delegation")}
        </button>
        {error === null ? null : (
          <p role="alert" className="text-terracotta mt-1 text-xs">
            {error}
          </p>
        )}
      </div>
    );
  }

  function handleDelegate(): void {
    if (agentId === null) {
      setError(tr("Choose an agent."));
      return;
    }
    setError(null);
    setSucceeded(false);
    startTransition(async () => {
      const result = await safeAction(() =>
        delegateTask({
          taskId: task.id,
          agentId,
          brief: brief.trim() === "" ? undefined : brief,
          // Only send a choice when there is one to make; otherwise the task keeps its pin.
          ...(repos.length > 0 ? { repoId } : {}),
        }),
      );
      if (result.ok) {
        setSucceeded(true);
        toast.success(tr("Delegated."));
      } else {
        setError(result.error.message);
      }
    });
  }

  return (
    <div data-testid="delegate-button" className={className}>
      <div className="space-y-2">
        <div>
          <label className={LABEL} htmlFor={`${ids}-agent`}>
            {tr("Delegate to")}
          </label>
          <AssigneePicker
            id={`${ids}-agent`}
            agents={aiAgents}
            value={agentId}
            onChange={setAgentId}
            allowUnassigned={false}
            placeholder={tr("Choose the agent…")}
            disabled={aiAgents.length === 0}
          />
          {aiAgents.length === 0 ? (
            <p className="text-text-muted mt-1 text-xs">
              {tr("No agents to delegate to yet.")}{" "}
              <Link
                href="/settings#agents"
                prefetch={false}
                className="text-teal focus-visible:ring-teal rounded-[2px] underline underline-offset-2 outline-none focus-visible:ring-2"
              >
                {tr("Add an agent")}
              </Link>
            </p>
          ) : null}
        </div>

        {/* Choose which linked repo the worker's worktree is cut from. */}
        {repos.length === 0 ? null : (
          <div>
            <label className={LABEL} htmlFor={`${ids}-repo`}>
              {tr("GitHub repository")}
            </label>
            <select
              id={`${ids}-repo`}
              className={FIELD}
              value={repoId ?? ""}
              disabled={pending}
              onChange={(event) => setRepoId(event.target.value === "" ? null : event.target.value)}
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

        <div>
          <label className={LABEL} htmlFor={`${ids}-brief`}>
            {tr("Instructions (optional)")}
          </label>
          <textarea
            id={`${ids}-brief`}
            className={cx(FIELD, "min-h-16 resize-y")}
            value={brief}
            onChange={(event) => setBrief(event.target.value)}
          />
        </div>

        <button
          type="button"
          className={BUTTON_DELEGATE}
          onClick={handleDelegate}
          disabled={pending || aiAgents.length === 0}
          aria-busy={pending}
        >
          {pending ? tr("Delegating…") : tr("Delegate")}
        </button>

        {succeeded ? <p className="text-teal text-xs">{tr("Delegated.")}</p> : null}
        {error === null ? null : (
          <p role="alert" className="text-terracotta text-xs">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
