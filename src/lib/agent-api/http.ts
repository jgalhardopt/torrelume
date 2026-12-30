/**
 * Shared plumbing for every Agent API route (docs/02 §1.2 and §4).
 *
 * Each handler in `service.ts` is wrapped by `runAgentRoute`, which does the
 * five things the contract demands of *all* of them: Bearer key verification,
 * the scope check, the 64 KB body cap, the `api_keys.last_used_at` bump, and
 * reducing any throw to the `{ error: { code, message, details? } }` envelope.
 * Nothing here talks to Supabase, so the routes stay unit-testable.
 */
import { z } from "zod";

import type { ApiKeyLookup, VerifiedApiKey } from "@/lib/auth/api-keys";
import { ApiError, toApiError, validationError } from "@/lib/auth/errors";
import { authenticateKey, type KeyThrottle } from "@/lib/auth/key-throttle";
import { MAX_BODY_BYTES, type AgentScope, type ErrorEnvelope } from "@/lib/contracts";
import type { CalendarDeps } from "@/lib/calendar/service";
import type { DelegateInput, DelegateOutcome } from "@/lib/hermes/delegate-core";
import type { ResumeInput } from "@/lib/hermes/resume";
import type { MailDigestSection } from "@/lib/mail/digest-briefing";
import { mayKnowAmounts, refuseShownAmounts } from "@/lib/money/guard";
import { readCappedBody } from "@/lib/security/read-body";
import type { SentinelaSection } from "@/lib/sentinel/briefing";

import type { AgentCrmStore } from "./crm-store";
import type { AgentMailDeps } from "./mail";
import type { AgentMoneyStore } from "./money";
import type { AgentRepository } from "./repository";

/**
 * The delegate hand-off, injected rather than imported: the Agent API
 * and the UI's *Delegar* button share `src/lib/hermes/delegate-core.ts`, but that
 * module needs a Supabase client and `AgentDeps` deliberately carries a repository
 * instead of one. `deps.ts` binds it to the service-role client; a test binds a stub.
 */
export type AgentDelegate = (input: DelegateInput) => Promise<DelegateOutcome>;

/**
 * Resumes the blocked Hermes kanban card after an approval decision.
 * Optional for the same reason `delegate` is: only the approve route needs it;
 * `deps.ts` binds the real `resumeHermesAfterDecision`, a test binds a stub.
 */
export type AgentResumeApproval = (input: ResumeInput) => Promise<unknown>;

export interface AgentDeps {
  repo: AgentRepository;
  /** `api_keys` lookup by `sha256(key)` — docs/02 §1.2. */
  lookupApiKey: ApiKeyLookup;
  now: () => Date;
  /** Request limits per key and address, shared with ingest. Absent = none (unit tests). */
  throttle?: KeyThrottle;
  /** Only `POST /api/agent/tasks/:id/delegate` needs it; absent elsewhere is fine. */
  delegate?: AgentDelegate;
  /** Only `POST /api/agent/tasks/:id/approve` needs it; absent elsewhere is fine. */
  resumeApproval?: AgentResumeApproval;
  /**
   * The Sentinela section of the briefing. Optional: absent (tests, a database without its tables)
   * or failing means `sentinela: null`, never a failed briefing.
   */
  sentinelBriefing?: (now: Date) => Promise<SentinelaSection | null>;
  /**
   * What the calendar routes hand to `src/lib/calendar/service.ts`. `deps.ts` binds the
   * same service client; a test binds an in-memory table and a fake mailer. Absent = the service's
   * own defaults.
   */
  calendar?: Partial<CalendarDeps>;
  /** Money for the person Atlas is answering, and the check on what it then writes. */
  money?: AgentMoneyStore;
  /**
   * The mail routes' gate (the mail-grant functions), Vault credentials and read-only IMAP.
   * Absent = those routes answer 501.
   */
  mail?: AgentMailDeps;
  /**
   * Contacts and conversations (`crm-store.ts`). Absent = those routes answer 501 and
   * the briefing's `seguimentos` is null.
   */
  crm?: AgentCrmStore;
  /**
   * The briefing's `mail_digest` section for this key: null unless it is Atlas's live
   * mail key. Absent or failing = `mail_digest: null`, never a failed briefing.
   */
  mailDigest?: (keyId: string, now: Date) => Promise<MailDigestSection | null>;
}

/** One structured log line per request, written via `src/lib/log.ts` by `runAgentHandler`. */
export interface AgentLog {
  route: string;
  status: number;
  /** `api_keys.name`, never the key itself. */
  source: string | null;
  task_id: string | null;
  error: string | null;
}

export interface AgentOutcome<T> {
  status: number;
  body: T | ErrorEnvelope;
  /** `Retry-After` on a 429. */
  headers?: Record<string, string>;
  log: AgentLog;
}

/** What a handler returns before it is wrapped into an outcome. */
export interface Handled<T> {
  status: number;
  body: T;
  /** Surfaces in the log line; not every route has one. */
  taskId?: string | null;
}

export interface RouteOptions {
  route: string;
  /**
   * The scope the key must hold. `null` only for the mail routes: there the mail-grant
   * database functions decide who may call, so a refused key still leaves its audit row.
   */
  scope: AgentScope | null;
  /**
   * Where an amount from Money may be written after all: under Money itself, and in a reply draft
   * that only the owner sees. Everywhere else it is refused (`refuseShownAmounts`).
   */
  amountsAllowed?: (body: unknown) => boolean;
}

export async function runAgentRoute<T>(
  deps: AgentDeps,
  request: Request,
  options: RouteOptions,
  handler: (key: VerifiedApiKey) => Promise<Handled<T>>,
): Promise<AgentOutcome<T>> {
  let source: string | null = null;

  try {
    const key = await authenticateKey(request, options.scope, deps);
    source = key.source;

    // docs/02 §1.2: a verified key bumps `last_used_at`. A failure here must not
    // cost the caller their answer, so it is swallowed.
    try {
      await deps.repo.touchApiKey(key.id, deps.now().toISOString());
    } catch {
      /* last_used_at is telemetry, not a gate. */
    }

    await checkAmounts(deps, request, key, options);
    const result = await handler(key);
    return {
      status: result.status,
      body: result.body,
      log: {
        route: options.route,
        status: result.status,
        source,
        task_id: result.taskId ?? null,
        error: null,
      },
    };
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      headers: apiError.headers(),
      log: {
        route: options.route,
        status: apiError.status,
        source,
        task_id: null,
        error: apiError.code,
      },
    };
  }
}

/** Reads a copy: the handler still gets the whole body, and answers for one that is too large. */
async function checkAmounts(
  deps: AgentDeps,
  request: Request,
  key: VerifiedApiKey,
  options: RouteOptions,
): Promise<void> {
  if (request.method === "GET" || deps.money === undefined || !mayKnowAmounts(key)) return;
  const raw = await readCappedBody(request.clone(), MAX_BODY_BYTES);
  if (raw === "too_large" || raw === "unreadable" || raw === "") return;
  if (options.amountsAllowed !== undefined) {
    try {
      if (options.amountsAllowed(JSON.parse(raw))) return;
    } catch {
      return; // not JSON: the handler answers 400
    }
  }
  await refuseShownAmounts(deps.money, key, raw);
}

/** 64 KB cap (docs/02 header), enforced while the body streams in. */
export async function readBody(request: Request): Promise<string> {
  const raw = await readCappedBody(request, MAX_BODY_BYTES);
  if (raw === "too_large") throw ApiError.payloadTooLarge();
  if (raw === "unreadable") throw ApiError.invalidRequest("Could not read the request body");
  return raw;
}

/** Reads the body under the cap and validates it; 400 for bad JSON, 422 for Zod (docs/02 header). */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  const raw = await readBody(request);

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw ApiError.invalidRequest("Body is not valid JSON");
  }

  return parseOrThrow(schema, json);
}

/** Query string → plain object → schema. Repeated keys keep their last value. */
export function parseQuery<S extends z.ZodType>(request: Request, schema: S): z.output<S> {
  const params = new URL(request.url).searchParams;
  const raw: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    // An empty `?status=` is the same as not sending it (docs/02 §4 shows bare keys).
    if (value !== "") raw[key] = value;
  }
  return parseOrThrow(schema, raw);
}

export function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

/** Route params are user input too: a non-uuid `:id` is a 422, not a database error. */
export function parseTaskId(id: string): string {
  return parseOrThrow(z.uuid(), id);
}

/**
 * `:ref` in `/api/agent/projects/:ref/notes` is a uuid **or** a slug, so the only
 * thing to reject here is an empty or absurd segment; `findProject` decides which
 * column it is (`looksLikeUuid`) and a miss is the 404.
 */
export function parseProjectRef(ref: string): string {
  return parseOrThrow(z.string().trim().min(1).max(200), decodeURIComponent(ref));
}
