/**
 * In-memory `AtlasRepository` for the unit tests.
 *
 * It models only what the service relies on: the 6 h `atlas.triaged` lookup,
 * the decision insert returning an id, and the `notified_at`/`channel` stamp.
 * `failOn` lets a test make one operation throw, which is how the "storage
 * failure → 5xx" branch is exercised.
 */
import type { Enums, Json } from "@/lib/db/types";

import {
  ATLAS_TRIAGED_EVENT,
  type AtlasDecisionInsert,
  type AtlasRepository,
  type PreviousTriage,
  type TaskEventInsert,
  type TaskWithProject,
} from "./repository";

export interface MemoryDecision {
  id: string;
  task_id: string;
  model: string;
  verdict: Enums<"atlas_verdict">;
  summary: string;
  action: string | null;
  reasoning: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  notified_at: string | null;
  channel: string | null;
}

export interface MemoryEvent {
  task_id: string;
  type: string;
  actor: string;
  payload: Json;
  created_at: string;
}

export interface MemoryAtlasState {
  tasks: TaskWithProject[];
  decisions: MemoryDecision[];
  events: MemoryEvent[];
}

export type AtlasRepositoryOperation =
  "findRecentTriage" | "insertDecision" | "insertEvent" | "getTaskWithProject" | "markDelivered";

export interface MemoryAtlasOptions {
  tasks?: TaskWithProject[];
  events?: MemoryEvent[];
  /** Operations that should throw, simulating a Postgres/PostgREST failure. */
  failOn?: AtlasRepositoryOperation[];
  /** `created_at` for events written without one. */
  now?: () => Date;
}

export interface MemoryAtlasRepository extends AtlasRepository {
  state: MemoryAtlasState;
}

export function createMemoryAtlasRepository(
  options: MemoryAtlasOptions = {},
): MemoryAtlasRepository {
  const now = options.now ?? (() => new Date());
  const state: MemoryAtlasState = {
    tasks: options.tasks ?? [],
    decisions: [],
    events: options.events ?? [],
  };
  const failOn = new Set<AtlasRepositoryOperation>(options.failOn ?? []);

  const guard = (operation: AtlasRepositoryOperation): void => {
    if (failOn.has(operation)) throw new Error(`supabase: ${operation} failed`);
  };

  let sequence = 0;
  const nextId = (): string => {
    sequence += 1;
    return `decision-${String(sequence).padStart(4, "0")}`;
  };

  const repo: MemoryAtlasRepository = {
    state,

    async findRecentTriage(taskId, since): Promise<PreviousTriage | null> {
      guard("findRecentTriage");
      const match = state.events
        .filter(
          (event) =>
            event.task_id === taskId &&
            event.type === ATLAS_TRIAGED_EVENT &&
            event.created_at >= since,
        )
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
      if (!match) return null;
      const payload = match.payload as { verdict?: unknown } | null;
      const verdict = payload?.verdict;
      return {
        verdict:
          verdict === "critical" || verdict === "notify" || verdict === "ignore" ? verdict : null,
        created_at: match.created_at,
      };
    },

    async insertDecision(row: AtlasDecisionInsert) {
      guard("insertDecision");
      const id = row.id ?? nextId();
      state.decisions.push({
        id,
        task_id: row.task_id,
        model: row.model,
        verdict: row.verdict,
        summary: row.summary,
        action: row.action ?? null,
        reasoning: row.reasoning ?? null,
        tokens_in: row.tokens_in ?? null,
        tokens_out: row.tokens_out ?? null,
        notified_at: row.notified_at ?? null,
        channel: row.channel ?? null,
      });
      return { id };
    },

    async insertEvent(row: TaskEventInsert) {
      guard("insertEvent");
      state.events.push({
        task_id: row.task_id,
        type: row.type,
        actor: row.actor,
        payload: row.payload ?? {},
        created_at: row.created_at ?? now().toISOString(),
      });
    },

    async getTaskWithProject(taskId) {
      guard("getTaskWithProject");
      return state.tasks.find((task) => task.id === taskId) ?? null;
    },

    async markDelivered(decisionId, patch) {
      guard("markDelivered");
      const decision = state.decisions.find((row) => row.id === decisionId);
      if (!decision) throw new Error(`memory: decision ${decisionId} not found`);
      decision.channel = patch.channel;
      decision.notified_at = patch.notified_at;
      if (patch.reasoning !== undefined) decision.reasoning = patch.reasoning;
    },
  };

  return repo;
}
