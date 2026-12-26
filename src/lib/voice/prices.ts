/**
 * What a call costs (docs/02 §11.4, ADR-0029 D6 + A2).
 *
 * `gemini-4-live`, paid tier, USD per 1M tokens (aistudio.google.com/docs/pricing#gemini-4-live,
 * read 11 Dec 2026): text in 0.75, audio in 3.00, text out 4.50 (thinking included), audio out 12.00.
 * USD→EUR at a fixed rate (an assumption, not a quote).
 *
 * `CallEnd.usage` (from the call view): `input_tokens` = the sum of every
 * `usageMetadata.promptTokenCount` of the call (each generation re-counts the whole context),
 * `output_tokens` = response + thinking tokens. Two totals, not the modality split, so a
 * reported call is priced **conservatively**: every input token at the audio-in rate and every
 * output token at the audio-out rate. With the text-history rebuild most input is text, so this
 * reads high (roughly up to 2× on input); it never reads low, which is what the €/month cap needs.
 *
 * An open call, a call ended without usage, and the sweep use the per-minute upper bound: A2's
 * measured €0.020/min with text history, plus 50 % margin.
 */

export const PRICE_USD_PER_M = {
  inText: 0.75,
  inAudio: 3.0,
  outText: 4.5,
  outAudio: 12.0,
} as const;
export const USD_TO_EUR = 0.86;
/** A2: €0.020/min measured with text history, plus a 50 % margin. */
export const UPPER_EUR_PER_MINUTE = 0.03;

export interface CallUsage {
  readonly input_tokens: number;
  readonly output_tokens: number;
}

const round8 = (value: number): number => Math.round(value * 1e8) / 1e8;

/** € for the reported totals, at the audio rates (see above). */
export function costFromUsage(usage: CallUsage): number {
  const usd =
    (usage.input_tokens * PRICE_USD_PER_M.inAudio +
      usage.output_tokens * PRICE_USD_PER_M.outAudio) /
    1e6;
  return round8(usd * USD_TO_EUR);
}

/** A2's measured €/min with text history: the least a call is billed per server-measured minute. */
export const FLOOR_EUR_PER_MINUTE = 0.02;

/**
 * What an ended call is billed when the browser reported usage: the larger of that usage's price and
 * the server-measured seconds at A2's €0.020/min, so zero or forged usage cannot lower the spend
 * (security review).
 */
export function billedEur(usage: CallUsage, seconds: number): number {
  return Math.max(costFromUsage(usage), round8((Math.max(0, seconds) / 60) * FLOOR_EUR_PER_MINUTE));
}

/** € for `seconds` of call at the upper bound. */
export function upperBoundEur(seconds: number): number {
  return round8((Math.max(0, seconds) / 60) * UPPER_EUR_PER_MINUTE);
}

/** How many whole seconds `eur` buys at the upper bound. */
export function secondsForEur(eur: number): number {
  return eur <= 0 ? 0 : Math.floor((eur / UPPER_EUR_PER_MINUTE) * 60);
}
