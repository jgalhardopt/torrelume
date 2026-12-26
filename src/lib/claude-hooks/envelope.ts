/**
 * The envelope the Claude Code pack's hook scripts send to `/api/hooks/claude-code`:
 * ADR-0021 D2b/D6, docs/02 §8.
 *
 *   { "event": "<session_start | session_end | stop | subscription_sample | task_event>",
 *     "session_id": "<Claude Code session_id>",
 *     "data": { …small, per event… } }
 *
 * Strict objects everywhere (an unknown key is refused), so nothing but the listed fields can ever
 * reach torrelume: no prompt, no transcript path, no message text, no todo subject. The working
 * directory arrives as its basename only, and a value that looks like a path is refused here and
 * again by the database (060). The RPCs (061) check every value a second time.
 */
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";

/** 64 KiB: the envelope is a few hundred bytes; anything near this is not from the pack. */
export const HOOKS_MAX_BODY_BYTES = 64 * 1024;

export const HOOK_EVENTS = [
  "session_start",
  "session_end",
  "stop",
  "subscription_sample",
  "task_event",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** Claude Code's session id (a UUID today); also safe as a file name on the client. */
export const sessionIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);

/** A directory's basename: no separator, no control character, ≤ 100 characters. */
export const cwdNameSchema = z
  .string()
  .min(1)
  .max(100)
  .refine(
    (value) =>
      !/[/\\]/.test(value) &&
      ![...value].some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      }),
    { message: "a directory basename, not a path" },
  );

/** Model id as Claude Code names it (`claude-opus-5-6`, `claude-opus-5-6[1m]`). */
const modelSchema = z.string().regex(/^[A-Za-z0-9][\][A-Za-z0-9._:/@-]{0,119}$/);

const startSourceSchema = z.enum(["startup", "resume", "clear", "compact", "fork"]);
const endReasonSchema = z.string().regex(/^[a-z][a-z_]{0,39}$/);

/** `rate_limits.*.used_percentage`: 0–100 (z.number() refuses NaN and ±Infinity). */
const pctSchema = z.number().min(0).max(100);
/** Unix epoch seconds (`rate_limits.*.resets_at`, and when the status line saw the sample). */
const epochSecondsSchema = z.number().int().min(1_000_000_000).max(9_999_999_999);

const sessionStartData = z.strictObject({
  source: startSourceSchema.optional(),
  cwd_name: cwdNameSchema.optional(),
  model: modelSchema.optional(),
  project_id: uuidSchema.optional(),
  task_id: uuidSchema.optional(),
});

const sessionEndData = z.strictObject({
  reason: endReasonSchema.optional(),
});

const stopData = z.strictObject({
  task_id: uuidSchema,
  stop_hook_active: z.boolean().optional(),
});

const subscriptionSampleData = z
  .strictObject({
    five_hour_pct: pctSchema.nullable().optional(),
    seven_day_pct: pctSchema.nullable().optional(),
    five_hour_resets_at: epochSecondsSchema.nullable().optional(),
    seven_day_resets_at: epochSecondsSchema.nullable().optional(),
    observed_at: epochSecondsSchema,
  })
  .refine((d) => d.five_hour_pct != null || d.seven_day_pct != null, {
    message: "at least one of five_hour_pct / seven_day_pct",
  });

const taskEventData = z.strictObject({
  kind: z.enum(["created", "completed"]),
});

export const hookEnvelopeSchema = z.discriminatedUnion("event", [
  z.strictObject({
    event: z.literal("session_start"),
    session_id: sessionIdSchema,
    data: sessionStartData.default({}),
  }),
  z.strictObject({
    event: z.literal("session_end"),
    session_id: sessionIdSchema,
    data: sessionEndData.default({}),
  }),
  z.strictObject({ event: z.literal("stop"), session_id: sessionIdSchema, data: stopData }),
  z.strictObject({
    event: z.literal("subscription_sample"),
    session_id: sessionIdSchema,
    data: subscriptionSampleData,
  }),
  z.strictObject({
    event: z.literal("task_event"),
    session_id: sessionIdSchema,
    data: taskEventData,
  }),
]);

export type HookEnvelope = z.infer<typeof hookEnvelopeSchema>;

/** Epoch seconds → ISO-8601 for the RPC's timestamptz arguments. */
export function epochToIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}
