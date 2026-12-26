/**
 * Mail Atlas read aloud is never stored (ADR-0029 A1 (1), docs/02 §11.4).
 *
 * ADR-0026 keeps message bodies out of torrelume. In a call, `ler_correio` returns text Atlas read from
 * mail; it is spoken, then dropped. What the routes write instead (on the server, before the write):
 *
 * - `atlas_call_handoffs.result_md` of a `ler_correio` hand-off: only `mailMarker(…)`, e.g.
 *   "[Atlas leu 2 emails — Contabilista: «Fatura»; Tomas — texto não guardado]" (sender and subject may
 *   stay). The text to speak is held in the app's memory and handed to the call once, by the poll
 *   that first answers `done` (`result_served_at`).
 * - `atlas_calls.transcript`: `redactTurns(…)`, two rules, both on the server:
 *   1. **tool timeline**: every Atlas turn from that hand-over until the owner's next *substantive* turn
 *      (3+ words that are not backchannel, with a readable time) AFTER the first Atlas turn of the
 *      window (the owner speaking before Atlas has read never closes it) becomes the hand-off's marker,
 *      whatever it says (a paraphrase too); "sim", "continua", "e depois" keep the window open;
 *   2. **content backstop**: any Atlas turn anywhere in the call that shares a run of
 *      `SHARED_RUN_WORDS` normalised words with a delivered mail text becomes that marker too. The
 *      mail texts are held in memory only, never persisted.
 *   Nothing the browser says about which turns read mail is trusted: incoming tags are dropped.
 * - The Telegram summary is built only from the stored, redacted transcript.
 *
 * The marker's words are a stored constant, the same in every language: `shownMarker` puts it in
 * the instance's language where people read it. What counts as backchannel is the language's
 * (`lang/`).
 *
 * The database checks the same marker shape (docs/01 §9.24, `atlas_call_is_mail_marker`): a
 * `ler_correio` result is null or a whole marker, and a transcript turn tagged with a hand-off is
 * exactly a marker.
 */

import { callLanguage } from "./lang";
import { normaliseTurn } from "./normalise";

/** Mirrors `atlas_call_is_mail_marker` (≤ 1000 characters, one line, whole string). */
export const MAIL_MARKER_MAX = 1000;
const SENDER_MAX = 80;
const SUBJECT_MAX = 120;
const MARKER_END = " — texto não guardado]";
const ITEM = `[^;«»[\\]\\r\\n]{1,${SENDER_MAX}}(?:: «[^«»[\\]\\r\\n]{1,${SUBJECT_MAX}}»)?`;
const MARKER_RE = new RegExp(
  `^\\[Atlas leu [0-9]{1,4} emails?(?: — ${ITEM}(?:; ${ITEM})*)? — texto não guardado\\]$`,
  "u",
);
/** A turn up to this long before the hand-over (clock jitter after skew correction) is also redacted. */
export const DEFAULT_GUARD_MS = 5_000;
/** How far before the hand-over an Atlas turn still counts as after it (clock jitter, skew-corrected). */
export const CLOCK_JITTER_MS = 1_000;
/** Content backstop: a run of this many consecutive normalised words shared with a mail text. */
export const SHARED_RUN_WORDS = 6;
/** A user turn closes a window only with this many words that are not backchannel. */
export const SUBSTANTIVE_WORDS = 3;
export interface MailSeen {
  readonly from: string;
  readonly subject?: string | null;
}

export interface TranscriptTurn {
  readonly seq: number;
  readonly role: "user" | "atlas";
  readonly text: string;
  readonly at: string;
  readonly handoff_id?: string;
  readonly redacted?: true;
}

/** One `ler_correio` hand-over to the call, as the server recorded it. */
export interface MailDelivery {
  readonly handoffId: string;
  readonly marker: string;
  /** `atlas_call_handoffs.result_served_at`, server clock, epoch ms. */
  readonly servedAt: number;
  /** The mail text handed to the call: held in the app's memory only, never persisted. */
  readonly text: string;
}

export interface RedactOptions {
  /** Server clock minus the browser's (`received_at − client_now` of the request carrying the turns). */
  readonly skewMs: number;
  readonly guardMs?: number;
}

/** One line, none of ; « » [ ], at most `max` characters. */
function clean(value: string, max: number): string {
  const line = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/[;«»[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** "[Atlas leu N email(s) — Sender: «Subject»; … — texto não guardado]", never over 1000 characters. */
export function mailMarker(count: number, seen: readonly MailSeen[]): string {
  const n = Math.min(9999, Math.max(0, Math.trunc(count)));
  const head = `[Atlas leu ${n} ${n === 1 ? "email" : "emails"}`;
  const items = seen.map((m) => {
    const from = clean(m.from, SENDER_MAX) || "?";
    const subject = m.subject ? clean(m.subject, SUBJECT_MAX) : "";
    return subject ? `${from}: «${subject}»` : from;
  });
  let list = "";
  for (const item of items) {
    const next = list ? `${list}; ${item}` : item;
    if (head.length + 3 + next.length + 3 + MARKER_END.length > MAIL_MARKER_MAX) {
      list = list ? `${list}; …` : "…";
      break;
    }
    list = next;
  }
  return list ? `${head} — ${list}${MARKER_END}` : `${head}${MARKER_END}`;
}

/** The database's shape for a stored marker: the whole string, nothing before or after. */
export function isMailMarker(text: string): boolean {
  return text.length <= MAIL_MARKER_MAX && MARKER_RE.test(text);
}

const STORED_MARKER_RE = /^\[Atlas leu (\d+) emails?(?: — (.*))? — texto não guardado\]$/u;

/**
 * A stored marker in the instance's language; any other text as it is. The stored form is a
 * constant the database checks, so only what people read (the page, Telegram, the voice) changes.
 */
export function shownMarker(text: string, language = callLanguage()): string {
  if (!isMailMarker(text)) return text;
  const parts = STORED_MARKER_RE.exec(text);
  return parts === null ? text : language.mailMarker(Number(parts[1]), parts[2] ?? null);
}

function words(text: string): string[] {
  return normaliseTurn(text).split(" ").filter(Boolean);
}

function runs(text: string, size: number): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  for (let i = 0; i + size <= w.length; i += 1) out.add(w.slice(i, i + size).join(" "));
  return out;
}

/** 3+ words that are not backchannel: only such a turn of the owner's ends a redaction window. */
export function isSubstantiveTurn(text: string, language = callLanguage()): boolean {
  const backchannel: ReadonlySet<string> = new Set(language.backchannel);
  const said = language.normalise(text).split(" ").filter(Boolean);
  return said.filter((word) => !backchannel.has(word)).length >= SUBSTANTIVE_WORDS;
}

/**
 * The transcript as it may be stored, by the tool timeline and the content backstop. Turns are taken in `seq` order, their
 * browser times corrected by `skewMs`. For each delivery, the window opens at `servedAt − guardMs`
 * and closes only at the owner's first **substantive** turn (`isSubstantiveTurn`) with a readable time at or
 * after `servedAt`; every Atlas turn inside it becomes that delivery's marker (`redacted: true`,
 * `handoff_id`). Then, anywhere in the call, an Atlas turn sharing a run of `SHARED_RUN_WORDS`
 * normalised words with a delivery's text becomes that marker too. Tags the browser sent are
 * dropped; nothing else is changed. An Atlas turn whose time cannot be read counts as inside an open
 * window; a user turn whose time cannot be read never closes one.
 */
export function redactTurns(
  turns: readonly TranscriptTurn[],
  deliveries: readonly MailDelivery[],
  { skewMs, guardMs = DEFAULT_GUARD_MS }: RedactOptions,
): TranscriptTurn[] {
  const ordered = turns
    .map(({ handoff_id: _tag, redacted: _flag, ...rest }) => ({ ...rest }) as TranscriptTurn)
    .sort((a, b) => a.seq - b.seq);
  const time = (turn: TranscriptTurn): number => {
    const t = Date.parse(turn.at);
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t + skewMs;
  };
  const marked = new Map<number, MailDelivery>();
  const sorted = [...deliveries].sort((a, b) => a.servedAt - b.servedAt);
  // 1. the tool timeline (fail closed)
  for (const d of sorted) {
    const start = d.servedAt - guardMs;
    // The window covers at least the first Atlas turn after the hand-over;
    // the owner speaking before that turn (barge-in, "espera") never closes it.
    let atlasSpoke = false;
    for (const turn of ordered) {
      const t = time(turn);
      if (turn.role === "user") {
        const readable = Number.isFinite(t);
        if (atlasSpoke && readable && t >= d.servedAt && isSubstantiveTurn(turn.text)) break;
        continue;
      }
      if (t < start) continue;
      // Only an Atlas turn clearly at or after the hand-over (1 s of clock jitter) lets a later
      // turn of the owner's close the window; one inside the guard before it, or with no readable
      // time, does not (fail closed).
      if (Number.isFinite(t) && t >= d.servedAt - CLOCK_JITTER_MS) atlasSpoke = true;
      if (!marked.has(turn.seq)) marked.set(turn.seq, d);
    }
  }
  // 2. the content backstop, over the whole call
  const mailRuns = sorted.map((d) => ({ d, runs: runs(d.text, SHARED_RUN_WORDS) }));
  for (const turn of ordered) {
    if (turn.role !== "atlas" || marked.has(turn.seq)) continue;
    const own = runs(turn.text, SHARED_RUN_WORDS);
    const hit = mailRuns.find(({ runs: r }) => [...own].some((x) => r.has(x)));
    if (hit !== undefined) marked.set(turn.seq, hit.d);
  }
  return ordered.map((turn) => {
    const d = marked.get(turn.seq);
    return d === undefined
      ? turn
      : { ...turn, text: d.marker, handoff_id: d.handoffId, redacted: true };
  });
}
