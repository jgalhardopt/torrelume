/**
 * Gate layer 2, the relay (ADR-0029 D4, docs/02 §11.2).
 * Its rules were tried against the live API before they were written down here.
 *
 * A gated **second** call (one that carries a `confirm_id`) is forwarded to `/tool` only if the
 * read-back was spoken (model output, then `turnComplete`) and a finished user transcript came
 * after it; its text goes to the server verbatim as `user_turn` (the server classifies it).
 * Otherwise the relay answers the model itself and calls nothing.
 *
 * Decisions issued with `tap_required` are never forwarded from the model: the first
 * presentation of a confirm id spends it, so a model call would burn the id the "Confirmar" tap
 * needs. The tap sends that second call itself (`takeForTap`).
 *
 * Pure: no timers, no DOM. The clock is passed in so tests drive it.
 */
import { READBACK_HEARD_MAX, USER_TURN_MAX } from "@/lib/voice/call-contract";
import { normaliseTurn } from "@/lib/voice/normalise";

import type { ToolRefusal } from "./contract";

/** Blank as the server's classifier sees it: ".", "…" or a zero-width space are no answer. */
const isBlank = (text: string): boolean => normaliseTurn(text) === "";

/** The server's confirm id lives 60 s (§11.2). */
export const CONFIRM_TTL_MS = 60_000;

export interface PendingConfirm {
  readonly confirmId: string;
  readonly tool: string;
  /** The parsed arguments of the first call: the tap's second call repeats them exactly. */
  readonly args: Record<string, unknown>;
  /** The function-call id of the first call: a tap's result goes back on it (WHEN_IDLE). */
  readonly fcId: string | undefined;
  readonly readback: string;
  readonly uiNonce: string | undefined;
  readonly tapRequired: boolean;
  readonly at: number;
  /** The `confirm` outcome reached the model (sent on the socket, not queued in the outbox). */
  delivered: boolean;
  /**
   * Delivered while a model turn was already under way: the rest of that turn is not the
   * read-back (the model had not spoken it), so the read-back can only start in a later turn.
   */
  awaitingTurnEnd: boolean;
  readbackStarted: boolean;
  readbackDone: boolean;
  /**
   * What the model said since the delivery, as its output transcript, up to the owner's answer
   * (the consent binding sends it as `readback_heard`; the server compares it with the
   * read-back it stored, and the read-back must come last). A piece of transcript that arrives
   * after the `turnComplete` belongs to the same speech: it lags the audio.
   */
  heard: string;
  /** Something of `heard` was dropped because it grew too long: the server then refuses it. */
  heardCut: boolean;
  userText: string;
}

export type GateDecision =
  | {
      readonly forward: true;
      readonly userTurn?: string;
      readonly readbackHeard?: string;
      readonly readbackCut?: true;
    }
  | { readonly forward: false; readonly code: ToolRefusal; readonly reason: string };

export class RelayGate {
  private readonly pending = new Map<string, PendingConfirm>();
  /** A model turn is under way: output seen, no `turnComplete` / `interrupted` yet. */
  private modelTurnOpen = false;

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A `confirm` outcome came back from `/tool`. One confirmation is open at a time: a new one
   * drops the older ones locally (the server voids them too), so one "sim" can never
   * release two gated calls; their second call is refused (`confirm_invalid`) and the model has
   * to read back again. `delivered` is false while the outcome waits in the outbox.
   */
  onConfirm(input: {
    confirmId: string;
    tool: string;
    args: Record<string, unknown>;
    fcId: string | undefined;
    readback: string;
    uiNonce?: string;
    tapRequired?: boolean;
    delivered?: boolean;
  }): void {
    this.pending.clear();
    const delivered = input.delivered ?? true;
    this.pending.set(input.confirmId, {
      confirmId: input.confirmId,
      tool: input.tool,
      args: input.args,
      fcId: input.fcId,
      readback: input.readback,
      uiNonce: input.uiNonce,
      tapRequired: input.tapRequired === true && input.uiNonce !== undefined,
      at: this.now(),
      delivered,
      awaitingTurnEnd: delivered && this.modelTurnOpen,
      readbackStarted: false,
      readbackDone: false,
      heard: "",
      heardCut: false,
      userText: "",
    });
  }

  /** Confirmations still open; older ones are dropped. */
  activeCount(): number {
    this.prune();
    return this.pending.size;
  }

  /** The open decision that waits for a tap, if any (the newest). */
  tapPending(): PendingConfirm | null {
    this.prune();
    let found: PendingConfirm | null = null;
    for (const entry of this.pending.values()) if (entry.tapRequired) found = entry;
    return found;
  }

  /** The `confirm` outcome was sent to the model (at once, or from the outbox after a rollover). */
  markDelivered(confirmId: string): void {
    const entry = this.pending.get(confirmId);
    if (entry === undefined || entry.delivered) return;
    entry.delivered = true;
    entry.awaitingTurnEnd = this.modelTurnOpen;
  }

  /**
   * Model **audio** (`modelTurn` parts with `inlineData`). Only audio in a model turn that began
   * after the entry's outcome was delivered is its read-back: what the model said before it had
   * the read-back text, including the rest of a turn already under way, does not count.
   * Output transcripts never start a read-back: they lag the audio, so a late transcript of the
   * previous generation can arrive after its `generationComplete` and after the delivery. They
   * do not change the turn state either (the session does not report them here): a late one
   * must not reopen a closed turn and hold the next read-back back.
   */
  onModelAudio(): void {
    for (const entry of this.pending.values()) {
      if (entry.readbackDone && isBlank(entry.userText)) {
        // The read-back turn has ended, so any model audio while the owner's answer is still blank
        // is new speech (whether or not a toolCall opened the turn): a "sim" now could answer
        // it. Start over; this turn is not a read-back either, so the model has to read back
        // again, in full, in a later turn. Once the owner's answer has started, the model's audio
        // (the turn carrying the second call) changes nothing.
        entry.readbackStarted = false;
        entry.readbackDone = false;
        entry.heard = "";
        entry.heardCut = false;
        entry.userText = "";
        entry.awaitingTurnEnd = true;
        continue;
      }
      if (entry.delivered && !entry.awaitingTurnEnd && !entry.readbackDone) {
        entry.readbackStarted = true;
      }
    }
    this.modelTurnOpen = true;
  }

  /**
   * `serverContent.outputTranscription.text`: heard text for the read-back of a delivered entry
   * (never starts one: transcripts lag the audio). A turn that ends without read-back audio
   * (a late transcript of an earlier generation) is dropped again at its `turnComplete`. Text that
   * comes after the read-back's `turnComplete` and before the owner answers still counts: they
   * heard it, so a question in it must reach the server's check.
   */
  onOutputTranscript(text: string): void {
    for (const entry of this.pending.values()) {
      const lateTail = entry.readbackDone && isBlank(entry.userText);
      if (entry.delivered && !entry.awaitingTurnEnd && (!entry.readbackDone || lateTail)) {
        const heard = entry.heard + text;
        // The server checks both ends of what was said, so a cut at either one has to be told.
        if (heard.length >= READBACK_HEARD_MAX) entry.heardCut = true;
        entry.heard = heard.slice(-READBACK_HEARD_MAX);
      }
    }
  }

  /** `serverContent.turnComplete`. */
  onTurnComplete(): void {
    for (const entry of this.pending.values()) {
      if (entry.readbackStarted) entry.readbackDone = true;
      else if (!entry.readbackDone) {
        entry.heard = "";
        entry.heardCut = false;
      }
      entry.awaitingTurnEnd = false;
    }
    this.modelTurnOpen = false;
  }

  /**
   * `serverContent.generationComplete`: the model finished generating, so the turn under way is
   * closed. The real API sends `toolCall → generationComplete → read-back →
   * generationComplete → turnComplete`: a confirm delivered after the tool call's generation
   * completed starts its read-back on the next output. Output still streaming without it keeps
   * the turn open. It does not finish a read-back: that is still `turnComplete`.
   */
  onGenerationComplete(): void {
    for (const entry of this.pending.values()) entry.awaitingTurnEnd = false;
    this.modelTurnOpen = false;
  }

  /**
   * A `toolCall` message is model output for turn tracking (it never starts a read-back): a confirm
   * delivered while the generation that carried the call is still open waits for it to end.
   * `generationComplete`, `turnComplete` or `interrupted` close it.
   */
  onToolCall(): void {
    this.modelTurnOpen = true;
  }

  /**
   * `serverContent.interrupted`: the turn under way ends without completing. A read-back cut
   * off by a barge-in does not count: it needs a complete later turn.
   */
  onInterrupted(): void {
    for (const entry of this.pending.values()) {
      entry.awaitingTurnEnd = false;
      if (!entry.readbackDone) {
        entry.readbackStarted = false;
        entry.heard = "";
        entry.heardCut = false;
      }
    }
    this.modelTurnOpen = false;
  }

  /**
   * `serverContent.inputTranscription.text`: only the newest open spoken (non-tap) confirmation
   * collects it, and only after its own read-back finished.
   */
  onInputTranscript(text: string): void {
    const entry = this.newestSpoken();
    if (entry === null || !entry.readbackDone) return;
    // Whitespace is not an answer: it must not shield a blank answer from the reset above.
    if (isBlank(entry.userText) && isBlank(text)) return;
    entry.userText += text;
  }

  private newestSpoken(): PendingConfirm | null {
    this.prune();
    let found: PendingConfirm | null = null;
    for (const entry of this.pending.values()) if (!entry.tapRequired) found = entry;
    return found;
  }

  /** Decide whether the model's call goes to `/tool`. */
  check(confirmId: string | undefined): GateDecision {
    if (confirmId === undefined) return { forward: true };
    this.prune();
    const entry = this.pending.get(confirmId);
    if (entry === undefined) {
      return { forward: false, code: "confirm_invalid", reason: "unknown_confirm_id" };
    }
    if (entry.tapRequired) {
      return { forward: false, code: "tap_required", reason: "tap_required" };
    }
    if (!entry.readbackDone) {
      return { forward: false, code: "no_user_turn", reason: "readback_not_finished" };
    }
    const turn = entry.userText.trim();
    if (isBlank(turn)) {
      return { forward: false, code: "no_user_turn", reason: "no_user_turn_after_readback" };
    }
    this.pending.delete(confirmId);
    return {
      forward: true,
      userTurn: turn.slice(0, USER_TURN_MAX),
      readbackHeard: entry.heard.trim(),
      ...(entry.heardCut ? { readbackCut: true as const } : {}),
    };
  }

  /** Whether this confirmation is still open (not spent, superseded or older than 60 s). */
  has(confirmId: string): boolean {
    this.prune();
    return this.pending.has(confirmId);
  }

  /** The "Confirmar" tap: hands the kept decision over once and forgets it (the tap decides). */
  takeForTap(confirmId: string): PendingConfirm | null {
    this.prune();
    const entry = this.pending.get(confirmId);
    if (entry === undefined || !entry.tapRequired) return null;
    this.pending.delete(confirmId);
    return entry;
  }

  /** Forget everything (a rebuilt session has no function calls of the old one). */
  clear(): void {
    this.pending.clear();
    this.modelTurnOpen = false;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, entry] of this.pending)
      if (now - entry.at > CONFIRM_TTL_MS) this.pending.delete(id);
  }
}
