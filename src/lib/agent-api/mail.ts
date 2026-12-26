/**
 * Agent API — Atlas and mail (ADR-0026 D2–D6 and amendment A1, docs/02 §4 addendum
 * "Mail").
 *
 *   GET  /api/agent/mail/access              → 200 { accounts, windows, pending, latest_request }
 *   POST /api/agent/mail/access              → 202 { grant_id, status: "pending", pending_until }
 *   GET  /api/agent/mail/messages?account=…  → 200 { messages, matched, window }        (mail_search)
 *   GET  /api/agent/mail/messages/:uid?…     → 200 { message, window }                  (mail_get)
 *
 * The POST is Atlas's `mail_access_request`; the two message routes are `mail_search` and
 * `mail_get` (the names the Atlas skill uses, part g). There are no MCP mail tools: MCP serves
 * mandates, and a mandate can never hold mail access (A1).
 *
 * **Who may call.** No `ApiScope` check here: the key is verified like any Agent API key, then the
 * mail-grant functions decide (`mail_grant_request`, `mail_grant_use`), which re-check on every call
 * that it is Atlas's live global key with `mail:read`. So a refused call from any other key still
 * writes its refused audit row (a Sentinela rule reads those).
 *
 * **Order of checks (D5, D6).** One `mail_grant_use` per call, and nothing is read before a window
 * allows it:
 *   - `mail_get` knows its UID: gate first (`list` for headers, `body` for content, 1 message, that
 *     UID), then the password from Vault, then IMAP.
 *   - `mail_search` cannot know the UIDs before searching, and the audit row must carry them. So it
 *     first asks `canList` (reads only, no row), and only if that says a window is open does it load
 *     the password and search; then `mail_grant_use` records the UIDs returned and the result is
 *     released only if that call says ok. When `canList` says no, `mail_grant_use` is called with 0
 *     messages so the refusal is written with its exact reason; Vault and IMAP are never touched.
 *
 * **Reads change nothing.** Folders are opened read-only (EXAMINE), list rows fetch no body
 * section, and a body is fetched with `BODY.PEEK[]` (imapflow's `source`), so `\Seen` never moves.
 *
 * **What leaves.** Headers per D4, or headers plus the plain text body (20 000 characters at most,
 * fenced as untrusted). Never HTML, attachments, database text or IMAP server text. Errors carry a
 * fixed English message and a `details.reason` code Atlas can act on.
 */
import { interpolate } from "@/i18n/core";
import { z } from "zod";

import type { VerifiedApiKey } from "@/lib/auth/api-keys";
import { ApiError, isApiError } from "@/lib/auth/errors";
import { log } from "@/lib/log";
import {
  AGENT_MAIL_NOTICE,
  agentContent,
  agentHeaders,
  type AgentMailContent,
  type AgentMailHeaders,
} from "@/lib/mail/agent-view";
import { MailError } from "@/lib/mail/errors";
import type { HeaderSearch } from "@/lib/mail/imap";
import type { MailCredentials, MessageDetail, MessageSummary } from "@/lib/mail/types";

import {
  parseJsonBody,
  parseOrThrow,
  parseQuery,
  runAgentRoute,
  type AgentDeps,
  type AgentOutcome,
} from "./http";
import type { AgentMailDraftDeps } from "./mail-draft";
import type { MailAccessStatus, MailGate, MailUseResult } from "./mail-gate";

/* -------------------------------------------------------------------------- */
/* Wiring                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * What the mail routes need. `deps.ts` binds the service-role gate, `loadMailCredentials` (Vault)
 * and the read-only IMAP helpers of `src/lib/mail/imap.ts`; a test binds fakes. Absent = every mail
 * route answers 501 (fails closed).
 */
export interface AgentMailDeps {
  gate: MailGate;
  credentials: (accountId: string) => Promise<MailCredentials>;
  imap: {
    search: (
      account: MailCredentials,
      mailbox: string,
      criteria: HeaderSearch,
      limit: number,
    ) => Promise<{ messages: MessageSummary[]; matched: number }>;
    summary: (
      account: MailCredentials,
      mailbox: string,
      uid: number,
    ) => Promise<MessageSummary | null>;
    message: (
      account: MailCredentials,
      mailbox: string,
      uid: number,
    ) => Promise<MessageDetail | null>;
  };
  /** Reply drafts (`mail_draft_save`). Absent = that route answers 501. */
  draft?: AgentMailDraftDeps;
  /**
   * ADR-0026 D10 — after a request is recorded, torrelume's own bot sends the owner the one-tap
   * message. Best effort and never throws; absent (tests, no bot configured) = nothing is sent. The
   * answer to Atlas does not change: it never sees a button or a nonce.
   */
  notifyRequest?: (grantId: string) => Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Contracts                                                                  */
/* -------------------------------------------------------------------------- */

/** D5: at most 50 messages listed per call. */
export const MAIL_SEARCH_MAX = 50;
export const MAIL_SEARCH_DEFAULT = 20;

/** A folder path as the Correio shows it: no control characters, 1–200 characters. */
const folderSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\u0000-\u001f\u007f]+$/, "folder: no control characters");

/** IMAP SINCE/BEFORE take a day. */
const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "not a date");

const flagSchema = z.enum(["1", "true", "0", "false"]).transform((v) => v === "1" || v === "true");

/** A header search term: one line, 1–200 characters. */
const termSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\u0000-\u001f\u007f]+$/, "one line, no control characters");

/**
 * `mail_search` query. Strict: an unknown key (a `text` or `body` search, say) is a 422. D4: header
 * fields only; searching the body on a headers window would answer questions about the content.
 */
export const mailSearchQuerySchema = z.strictObject({
  account: z.uuid(),
  folder: folderSchema.default("INBOX"),
  from: termSchema.optional(),
  to: termSchema.optional(),
  subject: termSchema.optional(),
  since: daySchema.optional(),
  before: daySchema.optional(),
  unseen: flagSchema.optional(),
  flagged: flagSchema.optional(),
  limit: z.coerce.number().int().min(1).max(MAIL_SEARCH_MAX).default(MAIL_SEARCH_DEFAULT),
});

/** `mail_get` query. `content=1` asks for the text body (needs a `content` window). */
export const mailGetQuerySchema = z.strictObject({
  account: z.uuid(),
  folder: folderSchema.default("INBOX"),
  content: flagSchema.default(false),
});

/** IMAP UIDs are non-zero 32-bit unsigned integers. */
const uidSchema = z.coerce.number().int().min(1).max(4_294_967_295);

/** `mail_access_request` body. Defaults: headers, 30 minutes (D2); 2 hours at most. */
export const mailAccessRequestSchema = z.strictObject({
  account_ids: z.array(z.uuid()).min(1).max(10),
  scope: z.enum(["headers", "content"]).default("headers"),
  minutes: z.number().int().min(1).max(120).default(30),
  reason: z.string().trim().min(1).max(500).optional(),
});

export interface MailWindowInfo {
  grant_id: string;
  scope: "headers" | "content";
  expires_at: string;
  bodies_left: number;
}

export interface MailSearchResponse {
  notice: string;
  account_id: string;
  folder: string;
  /** How many messages matched; `messages` is the newest `limit` of them. */
  matched: number;
  messages: AgentMailHeaders[];
  window: MailWindowInfo;
}

export interface MailGetResponse {
  notice: string;
  message: AgentMailHeaders | AgentMailContent;
  window: MailWindowInfo;
}

export interface MailAccessRequestResponse {
  grant_id: string;
  status: "pending";
  pending_until: string;
  message: string;
}

export type MailAccessStatusResponse = MailAccessStatus;

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

const REFUSAL_MESSAGES: Record<string, string> = {
  not_mail_key: "This key cannot use mail (ADR-0026: Atlas's mail key only)",
  account_not_allowed: "That account is not open to Atlas",
  no_open_window: interpolate(
    "No open window covers that account. Ask with POST /api/agent/mail/access, then wait for {owner}",
  ),
  scope_headers_only:
    "The open window is headers only; reading a message's text needs a content window",
  window_limit_reached: "This window's limit is used up (20 message texts per window)",
  no_draft_scope: "This key cannot save drafts",
};

/** A mail-grant refusal code → the house error envelope, with the code in `details.reason`. */
export function mailRefusal(reason: string, extra: Record<string, unknown> = {}): ApiError {
  const details = { reason, ...extra };
  switch (reason) {
    case "unknown_key":
    case "key_revoked":
    case "key_suspended":
      return ApiError.unauthorized("API key not usable for mail");
    case "rate_limited":
      return new ApiError(
        "rate_limited",
        "Too many mail calls (10 a minute); wait a minute",
        details,
      );
    case "pending_exists":
      return ApiError.conflict(interpolate("A request is already waiting for {owner}"), details);
    case "invalid_request":
    case "invalid_action":
      return ApiError.invalidRequest("Invalid mail request", details);
    case "invalid_scope":
    case "invalid_minutes":
    case "invalid_reason":
    case "invalid_accounts":
      return ApiError.validationFailed(details, "Invalid mail request");
    case "unexpected_answer":
      return ApiError.internal("Internal error");
    default:
      return ApiError.forbidden(REFUSAL_MESSAGES[reason] ?? "Mail access refused", details);
  }
}

/** A mail failure → a fixed message. Never the server's text or the account's label. */
function mailFailure(error: MailError): ApiError {
  switch (error.code) {
    case "not_found":
      return ApiError.notFound("Message or folder not found");
    case "too_large":
      return ApiError.validationFailed({ reason: "too_large" }, "Message too large to read here");
    case "no_password":
      return new ApiError("internal_error", "The account has no stored password", {
        reason: "no_password",
      });
    default:
      return new ApiError("internal_error", "The mail server did not answer; try again later", {
        reason: `mail_${error.code}`,
      });
  }
}

/**
 * The handler body: anything that is not already an `ApiError` becomes a bare 500. `runAgentRoute`
 * would otherwise put `error.message` in the body, and here that could be database or mail text.
 */
export async function guarded<T>(route: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isApiError(error)) throw error;
    if (error instanceof MailError) throw mailFailure(error);
    log("error", `${route}.failed`, { route, error: "internal_error" });
    throw ApiError.internal("Internal error");
  }
}

export function requireMail(deps: AgentDeps): AgentMailDeps {
  if (!deps.mail) throw ApiError.notImplemented("Mail is not configured on this server");
  return deps.mail;
}

function windowOf(result: Extract<MailUseResult, { ok: true }>): MailWindowInfo {
  return {
    grant_id: result.grant_id,
    scope: result.scope,
    expires_at: result.expires_at,
    bodies_left: result.bodies_left,
  };
}

/* -------------------------------------------------------------------------- */
/* Handlers                                                                   */
/* -------------------------------------------------------------------------- */

/** `GET /api/agent/mail/access` — Atlas's accounts, open windows and latest request. No mail read. */
export function handleMailAccessStatus(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<MailAccessStatusResponse>> {
  const route = "agent.mail.access";
  return runAgentRoute(deps, request, { route, scope: null }, (key) =>
    guarded(route, async () => {
      parseQuery(request, z.strictObject({}));
      const mail = requireMail(deps);
      if (!(await mail.gate.isMailKey(key.id))) {
        throw mailRefusal(await recordRefusal(mail, key, null, null));
      }
      return { status: 200, body: await mail.gate.status(key.id, deps.now()) };
    }),
  );
}

/** `POST /api/agent/mail/access` — `mail_access_request`: a pending request the owner decides in torrelume. */
export function handleMailAccessRequest(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<MailAccessRequestResponse>> {
  const route = "agent.mail.request";
  return runAgentRoute(deps, request, { route, scope: null }, (key) =>
    guarded(route, async () => {
      const body = await parseJsonBody(request, mailAccessRequestSchema);
      const mail = requireMail(deps);
      const result = await mail.gate.request({
        keyHash: key.keyHash,
        accountIds: body.account_ids,
        scope: body.scope,
        minutes: body.minutes,
        reason: body.reason ?? null,
      });
      if (!result.ok) {
        throw mailRefusal(
          result.reason,
          result.reason === "pending_exists" && result.grant_id
            ? { grant_id: result.grant_id }
            : {},
        );
      }
      if (mail.notifyRequest) await mail.notifyRequest(result.grant_id);
      return {
        status: 202,
        body: {
          grant_id: result.grant_id,
          status: "pending",
          pending_until: result.pending_until,
          message: interpolate(
            "Waiting for {owner} to decide in {app}. Nothing can be read until the window is opened; check GET /api/agent/mail/access.",
          ),
        },
      };
    }),
  );
}

/**
 * A refused call that never reached the IMAP side: `mail_grant_use` with 0 messages writes the
 * refusal with its own reason. Returns that reason (or `not_mail_key` should it, against the
 * pre-check, allow: then the row says allowed with 0 messages and nothing is read).
 */
async function recordRefusal(
  mail: AgentMailDeps,
  key: VerifiedApiKey,
  accountId: string | null,
  folder: string | null,
): Promise<string> {
  const result = await mail.gate.use({
    keyHash: key.keyHash,
    accountId,
    action: "list",
    messages: 0,
    folder,
    uids: null,
  });
  return result.ok ? "retry" : result.reason;
}

/** `GET /api/agent/mail/messages?account=&folder=&from=&to=&subject=&since=&before=&unseen=&flagged=&limit=` — `mail_search`. */
export function handleMailSearch(
  deps: AgentDeps,
  request: Request,
): Promise<AgentOutcome<MailSearchResponse>> {
  const route = "agent.mail.search";
  return runAgentRoute(deps, request, { route, scope: null }, (key) =>
    guarded(route, async () => {
      const q = parseQuery(request, mailSearchQuerySchema);
      const mail = requireMail(deps);

      if (!(await mail.gate.canList(key.id, q.account, deps.now()))) {
        const reason = await recordRefusal(mail, key, q.account, q.folder);
        if (reason === "retry") {
          // The window opened between the two reads. Nothing was read; the caller asks again.
          throw ApiError.conflict("The window changed while checking; retry", { reason: "retry" });
        }
        throw mailRefusal(reason);
      }

      const criteria: HeaderSearch = {
        ...(q.from ? { from: q.from } : {}),
        ...(q.to ? { to: q.to } : {}),
        ...(q.subject ? { subject: q.subject } : {}),
        ...(q.since ? { since: new Date(`${q.since}T00:00:00Z`) } : {}),
        ...(q.before ? { before: new Date(`${q.before}T00:00:00Z`) } : {}),
        ...(q.unseen === undefined ? {} : { unseen: q.unseen }),
        ...(q.flagged === undefined ? {} : { flagged: q.flagged }),
      };

      let found: { messages: MessageSummary[]; matched: number };
      try {
        const account = await mail.credentials(q.account);
        found = await mail.imap.search(account, q.folder, criteria, q.limit);
      } catch (error) {
        // The call still gets its row (allowed, 0 messages) and still counts towards the limit.
        await mail.gate
          .use({
            keyHash: key.keyHash,
            accountId: q.account,
            action: "list",
            messages: 0,
            folder: q.folder,
            uids: [],
          })
          .catch(() => undefined);
        throw error;
      }

      const messages = found.messages.slice(0, MAIL_SEARCH_MAX);
      const used = await mail.gate.use({
        keyHash: key.keyHash,
        accountId: q.account,
        action: "list",
        messages: messages.length,
        folder: q.folder,
        uids: messages.map((m) => m.uid),
      });
      // The window closed, or the limit hit, while IMAP answered: what was found is dropped.
      if (!used.ok) throw mailRefusal(used.reason);

      return {
        status: 200,
        body: {
          notice: AGENT_MAIL_NOTICE,
          account_id: q.account,
          folder: q.folder,
          matched: found.matched,
          messages: messages.map(agentHeaders),
          window: windowOf(used),
        },
      };
    }),
  );
}

/** `GET /api/agent/mail/messages/:uid?account=&folder=&content=1` — `mail_get`. */
export function handleMailGet(
  deps: AgentDeps,
  request: Request,
  rawUid: string,
): Promise<AgentOutcome<MailGetResponse>> {
  const route = "agent.mail.get";
  return runAgentRoute(deps, request, { route, scope: null }, (key) =>
    guarded(route, async () => {
      const uid = parseOrThrow(uidSchema, rawUid);
      const q = parseQuery(request, mailGetQuerySchema);
      const mail = requireMail(deps);

      // The UID is known: the window decides before anything is read (D2, D5).
      const used = await mail.gate.use({
        keyHash: key.keyHash,
        accountId: q.account,
        action: q.content ? "body" : "list",
        messages: 1,
        folder: q.folder,
        uids: [uid],
      });
      if (!used.ok) throw mailRefusal(used.reason);

      const account = await mail.credentials(q.account);
      const summary = await mail.imap.summary(account, q.folder, uid);
      if (!summary) throw ApiError.notFound("Message not found");
      const headers = agentHeaders(summary);

      let message: AgentMailHeaders | AgentMailContent = headers;
      if (q.content) {
        const detail = await mail.imap.message(account, q.folder, uid);
        if (!detail) throw ApiError.notFound("Message not found");
        message = agentContent(detail, headers);
      }

      return {
        status: 200,
        body: { notice: AGENT_MAIL_NOTICE, message, window: windowOf(used) },
      };
    }),
  );
}
