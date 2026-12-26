/**
 * The call's tools act as the `atlas` identity through the Agent API service layer
 * (docs/02 §11.2 step 5, ADR-0029 D2/D4): the very `handle*` functions behind `/api/agent/*` and
 * `/api/webhooks/ingest`, run in-process, so every scope check, validation rule, idempotency key,
 * audit row and `task_events.actor` is the one Atlas's own key gets on Telegram.
 *
 * The app does not hold Atlas's key (and must not: ADR-0026). So each invocation authenticates
 * with a per-process random `gsk_` key whose hash the injected `lookupApiKey` maps to **Atlas's
 * live global key row**, read fresh from `api_keys` every time: a revoked key, a suspended one
 * ("Parar tudo") or a removed scope is refused exactly as for the real key. That random key never
 * leaves this process, is never stored and opens nothing else (any other hash looks up as unknown).
 * The browser never sees it.
 *
 * Not wired: the mail routes (voice reads mail only through Hermes Atlas, `ler_correio`) and the
 * briefing's mail digest (A2: mail only through `ler_correio`).
 */
import type { ApiKeyLookup, ApiKeyRecord } from "@/lib/auth/api-keys";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

export type AgentOp =
  | "briefing"
  | "calendar.list"
  | "tasks.list"
  | "projects.list"
  | "contacts.search"
  | "ingest"
  | "tasks.patch"
  | "tasks.status"
  | "tasks.comment"
  | "tasks.delegate"
  | "projects.note"
  | "calendar.create"
  | "calendar.patch"
  | "calendar.cancel"
  | "interactions.log"
  | "interactions.follow_up"
  | "contacts.create"
  | "contacts.update";

export interface AgentInvocation {
  /** The `:id` / `:ref` path segment, when the route has one. */
  readonly id?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface AgentReply {
  readonly status: number;
  readonly body: unknown;
}

/** What the tool executors call; the tests pass a fake. */
export interface AtlasAgent {
  invoke(op: AgentOp, input?: AgentInvocation): Promise<AgentReply>;
}

/** A random key in the house format (`gsk_` + 32 base64url characters), for this process only. */
export function processKey(): string {
  return generateApiKey();
}

/**
 * The lookup: only `key`'s hash finds anything, and what it finds is Atlas's live global key as
 * `loadAtlasKey` reads it now (null = no such key: every call is a 401).
 */
export function atlasOnlyLookup(
  key: string,
  loadAtlasKey: () => Promise<ApiKeyRecord | null>,
): ApiKeyLookup {
  const hash = hashApiKey(key);
  return async (candidate: string) => (candidate === hash ? loadAtlasKey() : null);
}

const METHOD: Readonly<Record<AgentOp, "GET" | "POST" | "PATCH" | "DELETE">> = {
  briefing: "GET",
  "calendar.list": "GET",
  "tasks.list": "GET",
  "projects.list": "GET",
  "contacts.search": "GET",
  ingest: "POST",
  "tasks.patch": "PATCH",
  "tasks.status": "POST",
  "tasks.comment": "POST",
  "tasks.delegate": "POST",
  "projects.note": "POST",
  "calendar.create": "POST",
  "calendar.patch": "PATCH",
  "calendar.cancel": "DELETE",
  "interactions.log": "POST",
  "interactions.follow_up": "POST",
  "contacts.create": "POST",
  "contacts.update": "PATCH",
};

/** The synthetic request a handler reads (`Authorization`, body, query): never sent anywhere. */
export function agentRequest(key: string, op: AgentOp, input: AgentInvocation = {}): Request {
  const url = new URL(`http://torrelume.internal/voice/${op}`);
  for (const [name, value] of Object.entries(input.query ?? {})) url.searchParams.set(name, value);
  const method = METHOD[op];
  const hasBody = input.body !== undefined && method !== "GET";
  return new Request(url, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      "x-request-id": `atlas-call:${op}`,
      ...(hasBody ? { "content-type": "application/json" } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(input.body) } : {}),
  });
}
