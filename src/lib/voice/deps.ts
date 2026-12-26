/**
 * Production wiring of the call routes: the service-role client, Gemini, the Atlas agent
 * (the Agent API service layer as the `atlas` identity), Hermes (ADR-0025's client), Atlas's
 * Telegram chat, the summary model. Env is read here and nowhere deeper.
 */
import "server-only";

import { randomBytes } from "node:crypto";

import { createAgentDeps } from "@/lib/agent-api/deps";
import {
  handleCancelCalendarEvent,
  handleCreateCalendarEvent,
  handleListCalendarEvents,
  handlePatchCalendarEvent,
} from "@/lib/agent-api/calendar";
import {
  handleCreateFollowUp,
  handleLogInteraction,
  handleSearchContacts,
} from "@/lib/agent-api/crm";
import { handleCreateContact, handleUpdateContact } from "@/lib/agent-api/crm-contacts";
import type { AgentDeps } from "@/lib/agent-api/http";
import {
  handleBriefing,
  handleComment,
  handleCreateNote,
  handleDelegate,
  handleListProjects,
  handleListTasks,
  handlePatchTask,
  handleStatus,
} from "@/lib/agent-api/service";
import {
  answerAtlasApproval,
  createAtlasSession,
  DEFAULT_CHAT_TIMEOUT_MS,
  deleteAtlasSession,
  isAtlasError,
  openAtlasChatStream,
  readAtlasConfig,
  stopAtlasRun,
} from "@/lib/atlas/client";
import type { ApiKeyRecord } from "@/lib/auth/api-keys";
import type { Database } from "@/lib/db/types";
import { torrelumeBotConfig, settleAfterAppDecision } from "@/lib/torrelume-bot/mail";
import { resumeHermesAfterDecision } from "@/lib/hermes/resume";
import { createIngestDeps } from "@/lib/ingest/deps";
import { handleIngest } from "@/lib/ingest/service";
import { log } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";
import { sendTelegramMessage } from "@/lib/telegram/client";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  agentRequest,
  atlasOnlyLookup,
  processKey,
  type AgentOp,
  type AtlasAgent,
} from "./atlas-agent";
import { readCallConfig } from "./config";
import type { HermesPort } from "./handoffs";
import type { CallDeps } from "./service";
import { createSupabaseCallStore } from "./supabase-store";
import { createLlmSummariser } from "./summary-llm";
import { mintCallToken } from "./token";

/** Atlas's live global key row, read now (null: none, so every agent call is a 401). */
export function atlasKeyLoader(
  client: SupabaseClient<Database>,
): () => Promise<ApiKeyRecord | null> {
  return async () => {
    const agent = await client.from("agents").select("id").eq("slug", "atlas").maybeSingle();
    if (agent.error !== null || agent.data === null) return null;
    const { data, error } = await client
      .from("api_keys")
      .select("*")
      .eq("agent_id", agent.data.id)
      .is("mandate_id", null)
      .is("revoked_at", null)
      .order("created_at", { ascending: false })
      .limit(1);
    if (error !== null) throw new Error("atlas key lookup failed");
    const row = (data ?? [])[0] as
      (Partial<ApiKeyRecord> & Pick<ApiKeyRecord, "id" | "name" | "scopes">) | undefined;
    if (row === undefined) return null;
    return {
      id: row.id,
      name: row.name,
      scopes: row.scopes,
      revoked_at: row.revoked_at ?? null,
      suspended_at: row.suspended_at ?? null,
      agent_id: row.agent_id ?? null,
    };
  };
}

const PROCESS_KEY = "__torrelumeAtlasCallKey";
function key(): string {
  const g = globalThis as unknown as Record<string, string | undefined>;
  g[PROCESS_KEY] ??= processKey();
  return g[PROCESS_KEY]!;
}

/** The Agent API, in process, as Atlas (see `atlas-agent.ts`). */
export function createAtlasAgent(client: SupabaseClient<Database>): AtlasAgent {
  const lookupApiKey = atlasOnlyLookup(key(), atlasKeyLoader(client));
  const agentDeps = (): AgentDeps => {
    // No mail wiring and no mail digest: voice reads mail only through Hermes Atlas (A2).
    const { mail: _mail, mailDigest: _digest, ...rest } = createAgentDeps();
    return {
      ...rest,
      // `resumo_do_dia` is a read: the briefing must not mark Atlas's pending `notify` decisions as
      // delivered (the voice result does not carry them; Telegram Atlas's briefing still must).
      repo: { ...rest.repo, markNotificationsDelivered: async () => undefined },
      lookupApiKey,
    };
  };
  return {
    async invoke(op: AgentOp, input = {}) {
      const request = agentRequest(key(), op, input);
      const id = input.id ?? "";
      if (op === "ingest") {
        const outcome = await handleIngest({ ...createIngestDeps(), lookupApiKey }, request);
        return { status: outcome.status, body: outcome.body };
      }
      const deps = agentDeps();
      const run = (): Promise<{ status: number; body: unknown }> => {
        switch (op) {
          case "briefing":
            return handleBriefing(deps, request);
          case "calendar.list":
            return handleListCalendarEvents(deps, request);
          case "tasks.list":
            return handleListTasks(deps, request);
          case "projects.list":
            return handleListProjects(deps, request);
          case "contacts.search":
            return handleSearchContacts(deps, request);
          case "tasks.patch":
            return handlePatchTask(deps, request, id);
          case "tasks.status":
            return handleStatus(deps, request, id);
          case "tasks.comment":
            return handleComment(deps, request, id);
          case "tasks.delegate":
            return handleDelegate(deps, request, id);
          case "projects.note":
            return handleCreateNote(deps, request, encodeURIComponent(id));
          case "calendar.create":
            return handleCreateCalendarEvent(deps, request);
          case "calendar.patch":
            return handlePatchCalendarEvent(deps, request, id);
          case "calendar.cancel":
            return handleCancelCalendarEvent(deps, request, id);
          case "interactions.log":
            return handleLogInteraction(deps, request);
          case "interactions.follow_up":
            return handleCreateFollowUp(deps, request, id);
          case "contacts.create":
            return handleCreateContact(deps, request);
          case "contacts.update":
            return handleUpdateContact(deps, request, id);
          default:
            return Promise.resolve({ status: 501, body: null });
        }
      };
      const outcome = await run();
      return { status: outcome.status, body: outcome.body };
    },
  };
}

export function createHermesPort(): HermesPort {
  let timeoutMs = DEFAULT_CHAT_TIMEOUT_MS;
  try {
    timeoutMs = readAtlasConfig().chatTimeoutMs;
  } catch {
    // Not configured: every start fails as atlas_misconfigured, the timeout is moot.
  }
  return {
    timeoutMs,
    async createSession(title) {
      return (await createAtlasSession(title)).id;
    },
    openStream(sessionId, message, signal) {
      return openAtlasChatStream(sessionId, message, { signal });
    },
    stopRun(runId) {
      return stopAtlasRun(runId);
    },
    deleteSession(sessionId) {
      return deleteAtlasSession(sessionId);
    },
    answer(runId, answer) {
      return answerAtlasApproval(runId, answer);
    },
    failureOf(error) {
      return isAtlasError(error) && error.kind === "misconfigured"
        ? "atlas_misconfigured"
        : "atlas_offline";
    },
  };
}

/** One plain line to Atlas's Telegram chat (Atlas's bot, the owner's chat), as the calendar reminders. */
export async function notifyAtlasChat(text: string): Promise<boolean> {
  const result = await sendTelegramMessage(
    { chatId: process.env.TELEGRAM_ADMIN_CHAT_ID?.trim() ?? "", text: text.slice(0, 4000) },
    { botToken: process.env.TELEGRAM_BOT_TOKEN?.trim() },
  );
  return result.ok;
}

export function createCallDeps(): CallDeps {
  const client = createServiceClient();
  const config = readCallConfig();
  return {
    store: createSupabaseCallStore(client),
    config,
    now: () => new Date(),
    mint: (input) => mintCallToken({ ...input, apiKey: config.apiKey }),
    agent: createAtlasAgent(client),
    hermes: createHermesPort(),
    notify: notifyAtlasChat,
    summarise: createLlmSummariser(),
    resumeApproval: (input) => resumeHermesAfterDecision(input),
    settleMailMessage: (grantId) =>
      settleAfterAppDecision(() => {
        const bot = torrelumeBotConfig();
        return bot === null ? null : { db: client, config: bot };
      }, grantId),
    randomId: () => randomBytes(32).toString("base64url"),
    log: (level, event, fields) => log(level, event, fields),
  };
}
