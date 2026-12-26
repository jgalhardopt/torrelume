/**
 * "Chamadas" and the Sentinela "Voz" panel (ADR-0029 D5, D6, A1 (1), A1 (4)): how a
 * stored call is read for the page. Pure: no Supabase, no env, no clock of its own.
 *
 * The jsonb columns (`transcript`, `tools`, `limits`) are written by the server (docs/01 §9.24),
 * but the page still parses them entry by entry and drops what does not fit, so one odd entry
 * never takes the page down. Text is shown as stored: a mail turn is already the marker the
 * database checked (`atlas_call_is_mail_marker`); the page only puts its fixed words in the
 * instance's language (`shownMarker`).
 */
import { tr } from "@/i18n/voice";
import { z } from "zod";

import type { CallUsageRow } from "./limits";
import { usageSoFar } from "./limits";
import { monthRange } from "./time";

/* -------------------------------------------------------------------------- */
/* Labels                                                                      */
/* -------------------------------------------------------------------------- */

/** `atlas_calls.end_reason` (a fact, not a status: plain muted text, ADR-0022 D4). */
export const END_REASON_LABEL: Readonly<Record<string, string>> = {
  hangup: tr("Hung up"),
  call_limit: tr("Call limit"),
  day_limit: tr("Daily limit"),
  tab_closed: tr("Tab closed"),
  connection_lost: tr("Connection lost"),
  error: tr("Error"),
  swept: tr("Closed by the server"),
  kill_switch: tr("Stop everything"),
};

export function endReasonLabel(reason: string | null): string {
  if (reason === null) return tr("In progress");
  return END_REASON_LABEL[reason] ?? reason;
}

/** `atlas_calls.tools[].outcome`. */
export const TOOL_OUTCOME_LABEL: Readonly<Record<string, string>> = {
  result: tr("done"),
  confirm: tr("read-back to confirm"),
  handoff: tr("sent to Atlas"),
  refused: tr("refused"),
};

export type PillTone = "teal" | "orange" | "terracotta" | "muted";

/** `atlas_call_confirms.outcome` (null: never answered). Only `ok` let the action run. */
export const CONFIRM_OUTCOME: Readonly<Record<string, { label: string; tone: PillTone }>> = {
  ok: { label: tr("Confirmed"), tone: "teal" },
  call_ended: { label: tr("Call ended"), tone: "muted" },
  confirm_expired: { label: tr("Expired"), tone: "muted" },
  confirm_mismatch: { label: tr("Mismatch"), tone: "terracotta" },
  no_user_turn: { label: tr("No answer"), tone: "muted" },
  not_affirmed: { label: tr("Not confirmed"), tone: "muted" },
  ui_nonce_invalid: { label: tr("Invalid tap"), tone: "terracotta" },
  tap_required: { label: tr("Tap missing"), tone: "muted" },
  superseded: { label: tr("Replaced"), tone: "muted" },
  readback_mismatch: { label: tr("Read-back differs"), tone: "terracotta" },
  stale_turn: { label: tr("Old answer"), tone: "muted" },
};

export function confirmOutcome(outcome: string | null): { label: string; tone: PillTone } {
  if (outcome === null) return { label: tr("Unused"), tone: "muted" };
  return CONFIRM_OUTCOME[outcome] ?? { label: outcome, tone: "muted" };
}

/** `atlas_call_handoffs.status`. */
export const HANDOFF_STATUS: Readonly<Record<string, { label: string; tone: PillTone }>> = {
  running: { label: tr("Running"), tone: "orange" },
  done: { label: tr("Done"), tone: "teal" },
  failed: { label: tr("Failed"), tone: "terracotta" },
  lost: { label: tr("Lost"), tone: "terracotta" },
  denied_after_hangup: { label: tr("Denied after hang-up"), tone: "muted" },
  stopped: { label: tr("Stopped"), tone: "muted" },
};

export function handoffStatus(status: string): { label: string; tone: PillTone } {
  return HANDOFF_STATUS[status] ?? { label: status, tone: "muted" };
}

export const HANDOFF_KIND_LABEL: Readonly<Record<string, string>> = {
  ler_correio: tr("Read mail"),
  perguntar: tr("Ask Atlas"),
};

/** «2 min 5 s», «45 s», «30 min». */
export function durationText(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const whole = Math.round(seconds);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  if (m === 0) return `${s} s`;
  return s === 0 ? `${m} min` : `${m} min ${s} s`;
}

/* -------------------------------------------------------------------------- */
/* Stored shapes, parsed defensively                                           */
/* -------------------------------------------------------------------------- */

const turnSchema = z.object({
  seq: z.number().int(),
  role: z.enum(["user", "atlas"]),
  text: z.string(),
  at: z.string(),
  handoff_id: z.string().optional(),
  redacted: z.boolean().optional(),
});

export type CallTurn = z.infer<typeof turnSchema>;

const toolSchema = z.object({
  at: z.string(),
  tool: z.string(),
  outcome: z.string(),
  code: z.string().optional(),
  confirm_ref: z.number().int().optional(),
  handoff_id: z.string().optional(),
});

export type CallToolEntry = z.infer<typeof toolSchema>;

const limitsSchema = z.object({
  call_minutes: z.number().optional().catch(undefined),
  day_minutes: z.number().optional().catch(undefined),
  month_eur: z.number().optional().catch(undefined),
  day_seconds_left: z.number().optional().catch(undefined),
  month_eur_left: z.number().optional().catch(undefined),
  require_tap: z.boolean().optional().catch(undefined),
});

export type CallLimits = z.infer<typeof limitsSchema>;

function parseArray<T>(raw: unknown, schema: z.ZodType<T>): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const item of raw) {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** The turns in call order (`seq`), as stored. */
export function parseTranscript(raw: unknown): CallTurn[] {
  return parseArray(raw, turnSchema).sort((a, b) => a.seq - b.seq);
}

/** The tool timeline, as stored (the server appends in order). */
export function parseTools(raw: unknown): CallToolEntry[] {
  return parseArray(raw, toolSchema);
}

export function parseLimits(raw: unknown): CallLimits {
  const parsed = limitsSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
}

/**
 * How many tools the call used: every entry but the read-back issue (`confirm`), which is the
 * first half of a gated call, not a use (as the summary counts them, `toolsText`).
 */
export function toolCount(raw: unknown): number {
  return parseTools(raw).filter((entry) => entry.outcome !== "confirm").length;
}

/** The summary as one plain line for the list: Markdown marks removed, cut at `max`. */
export function summaryExcerpt(summary: string | null, max = 160): string | null {
  if (summary === null) return null;
  const plain = summary
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*]|\d+\.)\s+/gm, "")
    .replace(/[*_`>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain === "") return null;
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

/* -------------------------------------------------------------------------- */
/* Page views                                                                  */
/* -------------------------------------------------------------------------- */

export interface CallListItem {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly seconds: number | null;
  readonly endReason: string | null;
  readonly costEur: number | null;
  readonly costEstimated: boolean;
  readonly toolCount: number;
  readonly excerpt: string | null;
}

export interface CallConfirmView {
  readonly id: number;
  readonly tool: string;
  readonly readback: string;
  readonly createdAt: string;
  readonly usedAt: string | null;
  readonly outcome: string | null;
  /** The route heard the model say the read-back (its output transcription). */
  readonly heard: boolean | null;
  /** The owner's turn after it was an affirmed «sim» (decided by voice). */
  readonly affirmed: boolean | null;
  /** The "Confirmar" tap came (decisions only). */
  readonly uiConfirmed: boolean | null;
  readonly tapRequired: boolean;
  /** The text of the owner's answer, as stored. */
  readonly userTurn: string | null;
}

export interface CallHandoffPromptView {
  readonly command: string;
  readonly description: string;
  readonly choice: "once" | "deny" | null;
  readonly decidedBy: "voice" | "server_after_hangup" | "server_mail" | null;
}

export interface CallHandoffView {
  readonly id: string;
  readonly kind: string;
  readonly request: string;
  readonly status: string;
  readonly confirmRef: number | null;
  /** As stored: for `ler_correio`, null or exactly the mail marker (A1 (1)). */
  readonly resultMd: string | null;
  readonly error: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly deliveredVia: string | null;
  readonly prompt: CallHandoffPromptView | null;
}

export interface CallDetailView extends CallListItem {
  readonly model: string;
  readonly maxSeconds: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly limits: CallLimits;
  readonly summaryMd: string | null;
  readonly summarySentAt: string | null;
  readonly transcript: readonly CallTurn[];
  readonly transcriptTruncated: boolean;
  readonly tools: readonly CallToolEntry[];
  readonly confirms: readonly CallConfirmView[];
  readonly handoffs: readonly CallHandoffView[];
}

const promptSchema = z.object({
  command: z.string(),
  description: z.string().catch(""),
  choice: z.enum(["once", "deny"]).nullable().catch(null),
  decided_by: z.enum(["voice", "server_after_hangup", "server_mail"]).optional().catch(undefined),
});

export function parsePrompt(raw: unknown): CallHandoffPromptView | null {
  const parsed = promptSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    command: parsed.data.command,
    description: parsed.data.description,
    choice: parsed.data.choice,
    decidedBy: parsed.data.decided_by ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* Sentinela "Voz"                                                             */
/* -------------------------------------------------------------------------- */

export interface VoiceLedgerRow {
  readonly cost_eur: number | string;
  readonly occurred_at: string;
}

export interface VoiceLimits {
  readonly maxMinutes: number;
  readonly dayMinutes: number;
  readonly monthEur: number;
}

export interface VoicePanelData {
  /** Month bounds (the instance's time zone), ISO: [from, to). */
  readonly monthFrom: string;
  readonly monthTo: string;
  /** € of this month's `voice` ledger rows; null when the read failed. */
  readonly monthEur: number | null;
  /** The ledger rows behind it: one per ended call that was billed (they outlive a deleted call). */
  readonly callsThisMonth: number | null;
  /** Today's seconds as the token route counts them: open calls at their bound. */
  readonly daySeconds: number | null;
  readonly openCall: boolean;
  readonly limits: VoiceLimits;
  /** "Parar tudo" holds (`atlas_call_voice_stopped()`); null when it could not be read. */
  readonly stopped: boolean | null;
}

const inRange = (iso: string, range: { from: Date; to: Date }): boolean => {
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t >= range.from.getTime() && t < range.to.getTime();
};

/**
 * The panel's numbers. Month and day are the instance's (a call counts in the month and day it started,
 * as the limits do, docs/02 §11.1); rows outside them are ignored even if the query let them in.
 */
export function voicePanelNumbers(input: {
  readonly ledger: readonly VoiceLedgerRow[] | null;
  readonly calls: readonly CallUsageRow[] | null;
  readonly limits: VoiceLimits;
  readonly now: Date;
  readonly stopped: boolean | null;
}): VoicePanelData {
  const month = monthRange(input.now);
  let monthEur: number | null = null;
  let callsThisMonth: number | null = null;
  if (input.ledger !== null) {
    const rows = input.ledger.filter((row) => inRange(row.occurred_at, month));
    const sum = rows.reduce((total, row) => {
      const value = Number(row.cost_eur);
      return Number.isFinite(value) ? total + value : total;
    }, 0);
    monthEur = Math.round(sum * 1e8) / 1e8;
    callsThisMonth = rows.length;
  }
  const calls = input.calls;
  return {
    monthFrom: month.from.toISOString(),
    monthTo: month.to.toISOString(),
    monthEur,
    callsThisMonth,
    daySeconds: calls === null ? null : usageSoFar(calls, input.now).daySeconds,
    openCall: calls !== null && calls.some((row) => row.ended_at === null),
    limits: input.limits,
    stopped: input.stopped,
  };
}
