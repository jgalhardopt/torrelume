/**
 * Zod schemas for what the Hermes `api_server` adapter (v0.23.2, profile `atlas`)
 * sends back.
 *
 * Checked against a recorded live call (`__fixtures__/hermes-probe.ts`): the stream sends
 * `run.started{run_id}`, `message.started{message{id,role}}`, `assistant.delta{message_id,delta}`,
 * `assistant.completed{content}`, `run.completed{messages[…]}` (which carry the model's `reasoning`
 * and `reasoning_content`: never read here) and a final `done`; every event also carries
 * `session_id`, `run_id`, `seq` and `ts`. Messages are `{data:[…], pagination:{limit, offset, order,
 * returned}}` with numeric ids and epoch-second timestamps; sessions are `{data:[…], limit, offset,
 * has_more}` with `started_at`/`last_active` in epoch seconds. Tool and approval events were not
 * captured, so their schemas stay tolerant: unknown keys pass, most fields are optional and may be
 * `null` (Hermes sends explicit nulls, e.g. `preview: null` on `tool.completed`),
 * alternatives are accepted (`tool_name` or `name`), and the mappers in `chat-map.ts` drop what they
 * cannot read instead of throwing.
 *
 * Pure (no env, no `server-only`), so the mappers stay unit-testable.
 */
import { z } from "zod";

/** Epoch seconds (a float), as Hermes sends every time. */
const timeValue = z.number().nullable().optional();

export const hermesSessionSchema = z.looseObject({
  id: z.string(),
  title: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  started_at: timeValue,
  last_active: timeValue,
  message_count: z.number().nullable().optional(),
});
export type HermesSession = z.infer<typeof hermesSessionSchema>;

/**
 * `POST /api/sessions` → 201 `{ object: "hermes.session", session: {…} }` (PATCH likely the same).
 * Neither response body was captured by the probe, so `sessionFromResponse` falls back on a bare
 * `{ id, title? }`: an odd field type there must not turn every new chat into "Atlas offline".
 */
export const hermesSessionEnvelopeSchema = z.looseObject({
  session: hermesSessionSchema,
});

const hermesSessionRefSchema = z.looseObject({
  id: z.string(),
  title: z.string().nullable().optional().catch(null),
});

/** A create/rename response → the session (full when it fits, else just id and title), or null. */
export function sessionFromResponse(body: unknown): HermesSession | null {
  const envelope = hermesSessionEnvelopeSchema.safeParse(body);
  if (envelope.success) return envelope.data.session;
  const bare = hermesSessionSchema.safeParse(body);
  if (bare.success) return bare.data;
  const inner =
    typeof body === "object" && body !== null && "session" in body
      ? (body as { session: unknown }).session
      : body;
  const ref = hermesSessionRefSchema.safeParse(inner);
  return ref.success ? { id: ref.data.id, title: ref.data.title ?? null } : null;
}

/** `GET /api/sessions` → `{ object: "list", data: […], limit, offset, has_more }`. */
export const hermesSessionListSchema = z.looseObject({
  data: z.array(z.unknown()),
  has_more: z.boolean().optional(),
});

/** One row: `id` is a number, `role` is `user|assistant|tool|session_meta`. */
export const hermesMessageSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  role: z.string(),
  content: z.string().nullable().optional(),
  timestamp: timeValue,
});
export type HermesMessage = z.infer<typeof hermesMessageSchema>;

/**
 * `GET /api/sessions/{id}/messages` → `{ data: […], pagination: { limit, offset, order, returned } }`
 * (no `has_more`: a full page means there may be more).
 */
export const hermesMessageListSchema = z.looseObject({
  data: z.array(z.unknown()),
  pagination: z
    .looseObject({
      limit: z.number().optional(),
      offset: z.number().optional(),
      order: z.string().optional(),
      returned: z.number().optional(),
    })
    .optional(),
});

/* ----------------------------------------------------------------------------------------------
 * Session chat stream events (`POST /api/sessions/{id}/chat/stream`)
 * -------------------------------------------------------------------------------------------- */

export const hermesRunStartedSchema = z.looseObject({
  run_id: z.string().nullish(),
});

export const hermesDeltaSchema = z.looseObject({
  message_id: z.string().nullish(),
  delta: z.string().nullish(),
});

/** `assistant.completed{message_id, content}`: the whole reply, also when nothing was streamed. */
export const hermesCompletedSchema = z.looseObject({
  message_id: z.string().nullish(),
  content: z.string().nullish(),
});

export const hermesToolSchema = z.looseObject({
  tool_name: z.string().nullish(),
  name: z.string().nullish(),
  tool_call_id: z.string().nullish(),
  id: z.string().nullish(),
  // `args` and `preview` exist upstream and are deliberately never read.
});

export const hermesApprovalSchema = z.looseObject({
  run_id: z.string().nullish(),
  request_id: z.string().nullish(),
  choices: z.array(z.unknown()).nullish(),
  command: z.string().nullish(),
  description: z.string().nullish(),
});

/** Every event name the session stream is known to send; anything else is `unknown`. */
export const HERMES_EVENT_NAMES = [
  "run.started",
  "message.started",
  "assistant.delta",
  "assistant.commentary",
  "assistant.completed",
  "tool.progress",
  "tool.started",
  "tool.completed",
  "tool.failed",
  "approval.request",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "error",
  "done",
] as const;
export type HermesEventName = (typeof HERMES_EVENT_NAMES)[number];

/** A parsed upstream event. `unknown` keeps the name so a log line can say what was dropped. */
export type HermesEvent =
  | { readonly kind: "run.started"; readonly data: z.infer<typeof hermesRunStartedSchema> }
  | { readonly kind: "assistant.delta"; readonly data: z.infer<typeof hermesDeltaSchema> }
  | {
      readonly kind: "tool.started" | "tool.completed" | "tool.failed";
      readonly data: z.infer<typeof hermesToolSchema>;
    }
  | { readonly kind: "approval.request"; readonly data: z.infer<typeof hermesApprovalSchema> }
  | { readonly kind: "assistant.completed"; readonly data: z.infer<typeof hermesCompletedSchema> }
  | { readonly kind: "run.completed" | "run.failed" | "run.cancelled" | "error" | "done" }
  | {
      readonly kind: "message.started" | "assistant.commentary" | "tool.progress";
    }
  | { readonly kind: "unknown"; readonly name: string };

/**
 * One raw SSE frame → a `HermesEvent`. Never throws: a frame whose JSON does not parse, or does not
 * fit its schema, becomes `unknown` (and is dropped by the mapper).
 */
export function parseHermesEvent(frame: { event: string; data: string }): HermesEvent {
  const name = frame.event;
  let json: unknown = {};
  if (frame.data.trim() !== "") {
    try {
      json = JSON.parse(frame.data);
    } catch {
      return { kind: "unknown", name };
    }
  }

  const fit = <T>(schema: z.ZodType<T>): T | null => {
    const parsed = schema.safeParse(json);
    return parsed.success ? parsed.data : null;
  };

  switch (name) {
    case "run.started": {
      const data = fit(hermesRunStartedSchema);
      return data === null ? { kind: "unknown", name } : { kind: name, data };
    }
    case "assistant.delta": {
      const data = fit(hermesDeltaSchema);
      return data === null ? { kind: "unknown", name } : { kind: name, data };
    }
    case "tool.started":
    case "tool.completed":
    case "tool.failed": {
      const data = fit(hermesToolSchema);
      return data === null ? { kind: "unknown", name } : { kind: name, data };
    }
    case "approval.request": {
      const data = fit(hermesApprovalSchema);
      return data === null ? { kind: "unknown", name } : { kind: name, data };
    }
    case "assistant.completed": {
      const data = fit(hermesCompletedSchema);
      return data === null ? { kind: "unknown", name } : { kind: name, data };
    }
    case "run.completed":
    case "run.failed":
    case "run.cancelled":
    case "error":
    case "done":
    case "message.started":
    case "assistant.commentary":
    case "tool.progress":
      return { kind: name };
    default:
      return { kind: "unknown", name };
  }
}
