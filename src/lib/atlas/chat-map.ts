/**
 * Hermes shapes → torrelume's small, stable DTOs and the whitelisted chat events
 * (docs/02 §10, ADR-0025 D4/D6). Pure, so the filtering rules are unit-tested on their own.
 */
import { tr } from "@/i18n/atlas";
import {
  APPROVAL_CHOICES,
  ATLAS_ERROR_MESSAGES,
  TORRELUME_SESSION_SOURCE,
  TORRELUME_TITLE_PREFIX,
  isAtlasId,
  TITLE_MAX,
  type ApprovalChoice,
  type AtlasChatEvent,
  type AtlasMessage,
  type AtlasSession,
  type WithheldReason,
} from "./chat-contract";
import {
  hermesMessageSchema,
  hermesSessionSchema,
  type HermesEvent,
  type HermesSession,
} from "./hermes-schemas";

/* ----------------------------------------------------------------------------------------------
 * Titles and times
 * -------------------------------------------------------------------------------------------- */

/** The upstream title for a torrelume session: the prefix plus the user's text (never doubled). */
export function torrelumeTitle(title: string): string {
  const bare = stripTorrelumePrefix(title.trim()).trim();
  return `${TORRELUME_TITLE_PREFIX}${bare.slice(0, TITLE_MAX)}`;
}

export function stripTorrelumePrefix(title: string): string {
  return title.startsWith(TORRELUME_TITLE_PREFIX)
    ? title.slice(TORRELUME_TITLE_PREFIX.length)
    : title;
}

/** Sessions torrelume created: source `api_server` (when Hermes reports one) and the title prefix. */
export function isTorrelumeSession(session: HermesSession): boolean {
  const sourceOk =
    session.source === undefined ||
    session.source === null ||
    session.source === TORRELUME_SESSION_SOURCE;
  return (
    sourceOk &&
    typeof session.title === "string" &&
    session.title.startsWith(TORRELUME_TITLE_PREFIX)
  );
}

/** Epoch seconds, epoch millis or an ISO string → ISO-8601 UTC, or `null`. */
export function toIso(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  let ms: number;
  if (typeof value === "number") {
    ms = value < 1e12 ? value * 1000 : value;
  } else if (/^\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    ms = n < 1e12 ? n * 1000 : n;
  } else {
    ms = Date.parse(value);
  }
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/* ----------------------------------------------------------------------------------------------
 * DTOs
 * -------------------------------------------------------------------------------------------- */

export function toAtlasSession(session: HermesSession): AtlasSession {
  return {
    id: session.id,
    title: stripTorrelumePrefix(session.title ?? "").trim() || tr("Conversation"),
    created_at: toIso(session.started_at),
    updated_at: toIso(session.last_active),
    message_count: typeof session.message_count === "number" ? session.message_count : null,
  };
}

/** Raw list items → the torrelume sessions among them (bad rows and other clients' sessions dropped). */
export function toTorrelumeSessions(items: readonly unknown[]): AtlasSession[] {
  const out: AtlasSession[] = [];
  for (const item of items) {
    const parsed = hermesSessionSchema.safeParse(item);
    if (!parsed.success || !isAtlasId(parsed.data.id) || !isTorrelumeSession(parsed.data)) continue;
    out.push(toAtlasSession(parsed.data));
  }
  return out;
}

/**
 * Raw message rows → user and assistant text only: `tool`, `system`, `session_meta` and empty rows
 * are dropped, and only `id`, `role`, `content` and `timestamp` are read (never `reasoning`,
 * `reasoning_content` or `tool_calls`). `display_kind` is ignored: Hermes marks the user's own
 * API turns `internal_notification`, and they must still show.
 */
export function toAtlasMessages(items: readonly unknown[]): AtlasMessage[] {
  const out: AtlasMessage[] = [];
  for (const item of items) {
    const parsed = hermesMessageSchema.safeParse(item);
    if (!parsed.success) continue;
    const { role, content } = parsed.data;
    if (role !== "user" && role !== "assistant") continue;

    const text = content ?? "";
    if (text.trim() === "") continue;

    out.push({
      id: String(parsed.data.id),
      role,
      content: text,
      created_at: toIso(parsed.data.timestamp),
    });
  }
  return out;
}

/* ----------------------------------------------------------------------------------------------
 * Stream events
 * -------------------------------------------------------------------------------------------- */

const TOOL_NAME_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const COMMAND_MAX = 4000;
const DESCRIPTION_MAX = 2000;

const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

/**
 * Characters that make a command look like another one: control characters (a carriage return, an
 * escape), format characters (bidirectional overrides, zero-width ones) and any space but the plain
 * one. A new line and a tab are allowed: the card shows the command preformatted, so both are seen.
 */
const HIDDEN_RE = /[^\P{Cc}\n\t]|\p{Cf}|[^\S \n\t]/u;

/** Why this command cannot be allowed from the card, or null: it is not shown whole, or not as it is. */
export function withheldReason(command: string): WithheldReason | null {
  if (command.trim() === "") return "missing";
  if (command.length > COMMAND_MAX) return "clipped";
  return HIDDEN_RE.test(command) ? "hidden_characters" : null;
}

/** The intersection with what the web may offer; Hermes' list order is kept. */
export function webApprovalChoices(
  choices: readonly unknown[] | null | undefined,
): ApprovalChoice[] {
  if (choices === undefined || choices === null) return [...APPROVAL_CHOICES];
  return choices.filter(
    (choice): choice is ApprovalChoice =>
      typeof choice === "string" && (APPROVAL_CHOICES as readonly string[]).includes(choice),
  );
}

export interface ChatMapContext {
  /** The run id seen so far; approval events without their own fall back to it. */
  readonly runId: string | null;
  /**
   * Message ids that already streamed text, and whether any delta came without an id. Used so
   * `assistant.completed` fills in a reply only when nothing was streamed (no empty bubble).
   */
  readonly streamed?: { readonly ids: ReadonlySet<string>; readonly withoutId: boolean };
}

/** The `run_id` an upstream event carries, if any and if it is a safe id. */
export function runIdOf(event: HermesEvent): string | null {
  if (event.kind === "run.started") {
    return isAtlasId(event.data.run_id) ? event.data.run_id : null;
  }
  if (event.kind === "approval.request") {
    return isAtlasId(event.data.run_id) ? event.data.run_id : null;
  }
  return null;
}

/**
 * One upstream event → what the browser may see (often nothing). Tool arguments and previews,
 * commentary, upstream error text and unknown events never pass.
 */
export function toChatEvent(event: HermesEvent, context: ChatMapContext): AtlasChatEvent | null {
  switch (event.kind) {
    case "run.started": {
      const runId = runIdOf(event);
      return runId === null ? null : { type: "run", run_id: runId };
    }
    case "assistant.delta": {
      const text = event.data.delta;
      if (typeof text !== "string" || text === "") return null;
      const messageId = event.data.message_id;
      return isAtlasId(messageId)
        ? { type: "delta", text, message_id: messageId }
        : { type: "delta", text };
    }
    case "assistant.completed": {
      const text = event.data.content;
      if (typeof text !== "string" || text === "") return null;
      const messageId = event.data.message_id;
      const streamed = context.streamed;
      // Without stream bookkeeping we cannot tell a duplicate from a fill-in: drop it.
      if (streamed === undefined) return null;
      if (streamed.withoutId) return null;
      if (isAtlasId(messageId) ? streamed.ids.has(messageId) : streamed.ids.size > 0) return null;
      return isAtlasId(messageId)
        ? { type: "delta", text, message_id: messageId }
        : { type: "delta", text };
    }
    case "tool.started":
    case "tool.completed":
    case "tool.failed": {
      const rawName = event.data.tool_name ?? event.data.name;
      const name = typeof rawName === "string" && TOOL_NAME_RE.test(rawName) ? rawName : tr("tool");
      const status =
        event.kind === "tool.started"
          ? "started"
          : event.kind === "tool.completed"
            ? "completed"
            : "failed";
      const id = event.data.tool_call_id ?? event.data.id;
      return isAtlasId(id) ? { type: "tool", name, status, id } : { type: "tool", name, status };
    }
    case "approval.request": {
      const runId = runIdOf(event) ?? context.runId;
      if (runId === null) return null;
      const offered = webApprovalChoices(event.data.choices);
      const command = event.data.command ?? "";
      // What the owner cannot read exactly as it would run, they can only refuse.
      const withheld = withheldReason(command);
      // The run is paused until someone answers, so the card always offers at least "deny".
      const choices: ApprovalChoice[] =
        offered.length > 0 && withheld === null ? offered : ["deny"];
      return {
        type: "approval",
        run_id: runId,
        ...(isAtlasId(event.data.request_id) ? { request_id: event.data.request_id } : {}),
        command: clip(command, COMMAND_MAX),
        description: clip(event.data.description ?? "", DESCRIPTION_MAX),
        choices,
        ...(withheld === null ? {} : { withheld }),
      };
    }
    case "run.completed":
    // Hermes' own last frame. It follows `run.completed`, which already ended the proxy; on its own
    // (no `run.*` seen) it still means the turn is over.
    case "done":
      return { type: "done", status: "completed" };
    case "run.cancelled":
      return { type: "done", status: "cancelled" };
    case "run.failed":
      return { type: "error", code: "run_failed", message: ATLAS_ERROR_MESSAGES.run_failed };
    case "error":
      return { type: "error", code: "atlas_error", message: ATLAS_ERROR_MESSAGES.atlas_error };
    default:
      return null;
  }
}
