/**
 * ADR-0009 — the one implementation of "hand this task to a Hermes worker".
 *
 * Extracted verbatim from `src/actions/delegate.ts` so the two doors onto the same
 * operation cannot drift: the admin UI's *Delegar* button (a Server Action holding a
 * cookie-backed, RLS'd client) and `POST /api/agent/tasks/:id/delegate` (the Agent
 * API holding the service-role client). Both call `delegateToHermes` with their own
 * client and their own `task_events.actor`; everything after that — the frozen
 * `torrelume-kanban` `create` payload of docs/02 §6.1, the claim, the failure bookkeeping
 * — is identical by construction.
 *
 * Deliberately **not** a `"use server"` module (`src/test/use-server-exports.test.ts`
 * would reject its non-function exports, and a route handler must be able to import
 * it without Next treating it as an action endpoint).
 *
 * Failure is data, never a throw: `postKanbanAction` already swallows transport
 * errors, and a delegation that Hermes refuses must still leave the task readable and
 * the reason recorded (`tasks.metadata.delegation_error` + a `comment` event).
 */
import { tr } from "@/i18n/agents";
import type { SupabaseClient } from "@supabase/supabase-js";

import { hermesKanbanCreateSchema } from "@/lib/contracts/hermes";
import type { Database, Enums, Json } from "@/lib/db/types";
import { siteUrl } from "@/lib/site-url";

import { postKanbanAction, type PostKanbanErrorCode } from "./client";
import { hermesFailurePhrase } from "./failure";

type Client = SupabaseClient<Database>;

/** docs/02 §6.1 example (`"max_runtime": "2h"`); no other default is documented. */
export const DEFAULT_MAX_RUNTIME = "2h";

/** `payload.via` on the events the UI door writes. */
export const DELEGATE_VIA = "delegate";

/** The `agents` columns a delegation needs, with the Hermes profile already proven. */
export interface DelegateAgent {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly hermes_profile: string;
}

/** The `tasks` columns a delegation reads. Both callers pass a full row; this is the subset used. */
export interface DelegateTask {
  readonly id: string;
  readonly title: string;
  readonly description_md: string;
  readonly priority: Enums<"task_priority">;
  readonly deadline_at: string | null;
  readonly project_id: string | null;
  /** The repo pinned to this task, or `null` for the board default workdir. */
  readonly repo_id: string | null;
  readonly metadata: Json;
  /** The card already on it, from an earlier delegation or another key. */
  readonly external_ref: string | null;
  /** Another person whose words are in the task (ADR-0032 D7). */
  readonly edited_by: string | null;
}

export interface DelegateInput {
  readonly task: DelegateTask;
  readonly agent: DelegateAgent;
  /** `task_events.actor` — `admin` from the UI, the API key name from the Agent API. */
  readonly actor: string;
  /** `payload.via` — which door was used. Defaults to `delegate` (the UI). */
  readonly via?: string | undefined;
  /** Overrides `tasks.description_md` in the brief handed to the worker. */
  readonly brief?: string | undefined;
  /**
   * Explicit repo override. `undefined` uses `task.repo_id`; `null` forces the
   * board default workdir; an id must belong to the task's project. The resolved value is
   * persisted on the task, so the choice sticks.
   */
  readonly repoId?: string | null | undefined;
}

export type DelegateOutcome =
  | { readonly ok: true; readonly external_ref: string }
  /** Hermes refused, timed out or is unconfigured — `502 hermes_failed` on the API. */
  | {
      readonly ok: false;
      readonly kind: "hermes";
      readonly code: PostKanbanErrorCode;
      readonly status: number | null;
      readonly message: string;
    }
  /** The task vanished between the read and the claim (or RLS hid it). */
  | { readonly ok: false; readonly kind: "not_found"; readonly message: string }
  /** The pinned repo is not the project's, or the task carries a colleague's words nobody accepted. */
  | { readonly ok: false; readonly kind: "validation"; readonly message: string }
  | { readonly ok: false; readonly kind: "internal"; readonly message: string };

/**
 * `torrelume:<task_id>` — the Kanban `--idempotency-key` the kanban script builds (docs/02
 * §6.1), and therefore the only stable reference torrelume can name at hand-off time. The
 * real Kanban card id arrives asynchronously on
 * `POST /api/agent/tasks/:id/external-ref`, which is why the delegate route answers
 * `202`, not `201`.
 */
export function kanbanIdempotencyKey(taskId: string): string {
  return `torrelume:${taskId}`;
}

/** The callback the Hermes worker reports back to (docs/02 §6.1 `callback.ingest_url`). */
export const ingestCallbackUrl = (): string => `${siteUrl()}/api/webhooks/ingest`;

/**
 * docs/02 §6.1: recorded in `tasks.metadata` on a failed hand-off; `delegationErrorSchema`
 * in `src/lib/contracts/hermes.ts` documents this exact shape.
 */
export function withDelegationError(metadata: Json, status: number | null, message: string): Json {
  const base =
    metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, Json>)
      : {};
  return {
    ...base,
    delegation_error: {
      at: new Date().toISOString(),
      action: "create",
      status,
      message: message.slice(0, 500),
    },
  } as Json;
}

/** The inverse: a hand-off that succeeded retires the record of the one that did not. */
export function withoutDelegationError(metadata: Json): Json {
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return metadata;
  const rest = { ...(metadata as Record<string, Json>) };
  delete rest.delegation_error;
  return rest as Json;
}

/**
 * Append a `task_events` row. Never fails the caller — the mutation it documents already
 * committed (or, for a delegation failure, is the whole point of the call).
 */
export async function recordDelegateEvent(
  supabase: Client,
  taskId: string,
  type: string,
  actor: string,
  payload: Record<string, unknown>,
  via: string = DELEGATE_VIA,
): Promise<void> {
  const { error } = await supabase.from("task_events").insert({
    task_id: taskId,
    type,
    actor,
    payload: { via, ...payload } as Json,
  });

  if (error !== null)
    console.error(`torrelume delegate: task_events insert failed — ${error.message}`);
}

export type HermesProject = {
  slug: string;
  name: string;
  context_md: string;
  goals_md: string;
} | null;

export async function loadHermesProject(
  supabase: Client,
  projectId: string | null,
): Promise<{ ok: true; project: HermesProject } | { ok: false; message: string }> {
  if (projectId === null) return { ok: true, project: null };

  const { data, error } = await supabase
    .from("projects")
    .select("slug, name, context_md, goals_md")
    .eq("id", projectId)
    .maybeSingle();

  if (error !== null) return { ok: false, message: error.message };
  if (data === null) return { ok: true, project: null }; // deleted between read and delegate — inbox-like
  return { ok: true, project: data };
}

/** ADR-0017 — the payload shape docs/02 §6.1 carries, or `null` for "no repo". */
export type HermesRepoRef = { readonly url: string; readonly name: string } | null;

/** Why a task with a colleague's words in it is not handed over. */
export const COLLEAGUE_TEXT_FIRST = (): string =>
  tr(
    "A colleague wrote this task, changed its text or assigned it. Read it and accept the text on the task first.",
  );

type HermesRepoResult =
  | { readonly ok: true; readonly repo: HermesRepoRef }
  | { readonly ok: false; readonly kind: "not_found" | "validation"; readonly message: string }
  | { readonly ok: false; readonly kind: "internal"; readonly message: string };

/**
 * Resolve the repo a delegation will pin.
 *
 * The FK only proves the row exists; the **project match** is the rule that stops a task
 * pinning another project's repo, and it is checked here — the one place both the UI and
 * the Agent API delegate through (ADR-0017).
 */
async function loadHermesRepo(
  supabase: Client,
  repoId: string | null,
  projectId: string | null,
): Promise<HermesRepoResult> {
  if (repoId === null) return { ok: true, repo: null };

  const { data, error } = await supabase
    .from("project_repos")
    .select("repo_url, repo_name, project_id")
    .eq("id", repoId)
    .maybeSingle();

  if (error !== null) return { ok: false, kind: "internal", message: error.message };
  if (data === null) {
    return { ok: false, kind: "not_found", message: tr("Repository not found.") };
  }
  if (data.project_id !== projectId) {
    return {
      ok: false,
      kind: "validation",
      message: tr("The repository does not belong to this project."),
    };
  }

  return { ok: true, repo: { url: data.repo_url, name: data.repo_name } };
}

/**
 * The card the bridge put on the task while the hand-off was waiting, for the event that vouches for
 * it (`./card.ts`); null when it has not reported one yet.
 */
function newCard(
  before: string | null,
  after: readonly { readonly external_ref?: string | null }[] | null,
): string | null {
  const ref = after?.[0]?.external_ref ?? null;
  return ref === before ? null : ref;
}

/**
 * POST `torrelume-kanban` `create`, then on a 2xx claim the task locally
 * (`assignee_id`, `assignee_type: 'ai'`, `status: 'in_progress'`). On failure the task
 * is left exactly as it was apart from `metadata.delegation_error` and a `comment`
 * event naming the reason.
 */
export async function delegateToHermes(
  supabase: Client,
  input: DelegateInput,
): Promise<DelegateOutcome> {
  const { task, agent, actor } = input;
  const via = input.via ?? DELEGATE_VIA;

  // A worker takes a task's text for its orders, and its key may reach other projects. So this is where a
  // colleague's words stop, whichever door the hand-off came through and whatever instructions go with it: the
  // title and the task itself reach the worker too.
  if (task.edited_by) return { ok: false, kind: "validation", message: COLLEAGUE_TEXT_FIRST() };

  const projectResult = await loadHermesProject(supabase, task.project_id);
  if (!projectResult.ok) return { ok: false, kind: "internal", message: projectResult.message };

  // Explicit override wins; otherwise the pin already on the task. `?? null`
  // tolerates a row read from a build older than the migration (field absent).
  const repoId = (input.repoId === undefined ? task.repo_id : input.repoId) ?? null;
  const repoResult = await loadHermesRepo(supabase, repoId, task.project_id);
  if (!repoResult.ok) {
    return { ok: false, kind: repoResult.kind, message: repoResult.message };
  }

  const payload = hermesKanbanCreateSchema.parse({
    action: "create",
    task_id: task.id,
    title: task.title,
    description_md: input.brief ?? task.description_md,
    priority: task.priority,
    deadline_at: task.deadline_at,
    project: projectResult.project,
    repo: repoResult.repo,
    assignee_profile: agent.hermes_profile,
    max_runtime: DEFAULT_MAX_RUNTIME,
    skills: ["torrelume"],
    external_ref: null,
    callback: { ingest_url: ingestCallbackUrl() },
  });

  const cardBefore = task.external_ref;
  const result = await postKanbanAction(payload);

  if (!result.ok) {
    const status = "status" in result ? (result.status ?? null) : null;
    const { data: left } = await supabase
      .from("tasks")
      .update({ metadata: withDelegationError(task.metadata, status, result.error) })
      .eq("id", task.id)
      .select("id, external_ref");

    await recordDelegateEvent(
      supabase,
      task.id,
      "comment",
      actor,
      {
        // The comment is read on screen: the cause in pt-PT; the raw text is in metadata.
        note_md: tr("Could not delegate to {name}: {code}.", {
          name: agent.name,
          code: hermesFailurePhrase(result.code, status),
        }),
        agent_id: agent.id,
        code: result.code,
        card: newCard(cardBefore, left),
      },
      via,
    );

    return { ok: false, kind: "hermes", code: result.code, status, message: result.error };
  }

  const { data, error } = await supabase
    .from("tasks")
    .update({
      assignee_id: agent.id,
      assignee_type: "ai",
      status: "in_progress",
      // Persist the resolved pin so the task remembers which repo this card ran in.
      repo_id: repoId,
      // A retry after a failed hand-off must not keep advertising the old failure.
      metadata: withoutDelegationError(task.metadata),
    })
    .eq("id", task.id)
    .select("id, external_ref");

  if (error !== null) return { ok: false, kind: "internal", message: error.message };
  if ((data ?? []).length === 0) {
    return { ok: false, kind: "not_found", message: tr("Task not found.") };
  }

  await recordDelegateEvent(
    supabase,
    task.id,
    "update",
    actor,
    {
      delegated_to: agent.id,
      card: newCard(cardBefore, data),
      assignee_profile: agent.hermes_profile,
      ...(repoResult.repo === null ? {} : { repo: repoResult.repo.name }),
    },
    via,
  );

  return { ok: true, external_ref: kanbanIdempotencyKey(task.id) };
}
