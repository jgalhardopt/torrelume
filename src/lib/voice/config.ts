/**
 * The call's server-side settings (docs/02 §11, ADR-0029 D6 + A2).
 *
 * Read lazily, never at import, so a build without the variables does not throw. The Gemini key is
 * returned only to the token minting code (`token.ts`); nothing else logs or forwards it.
 *
 *   GEMINI_VOICE_API_KEY              server-only; missing → `502 voice_misconfigured`, no "Call" button
 *   ATLAS_CALL_MAX_MINUTES            per call, default 30 (1..120)
 *   ATLAS_CALL_DAY_MINUTES            per day (the instance's time zone), default 120 (1..1440)
 *   ATLAS_CALL_MONTH_EUR              per month (the same), default 30 (0..1000)
 *   ATLAS_CALL_DECISIONS_REQUIRE_TAP  decisions need the "Confirm" tap; only "false" lets a spoken
 *                                     yes decide (A1 (5))
 *   ATLAS_CALL_VOCABULARY             names the speech recognition should know, comma separated
 *   ATLAS_CALL_VOICE                  a Gemini prebuilt voice, default the language's (`lang/`)
 *
 * The speech language is the instance's (`APP_LOCALE`).
 */
import { callLanguage } from "./lang";

/** A2: fixed on the server, locked in the token; the browser chooses none of them. */
export const VAD_SILENCE_MS = 500;
/** A high sliding-window trigger as a safety net only (A2: a low one forgets and saves less). */
export const COMPRESSION_TRIGGER_TOKENS = 32_000;
export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com";
export const GEMINI_API_VERSION = "v1beta";

export const DEFAULTS = { maxMinutes: 30, dayMinutes: 120, monthEur: 30 } as const;

export interface CallConfig {
  /** Null when `GEMINI_VOICE_API_KEY` is not set. */
  readonly apiKey: string | null;
  readonly maxMinutes: number;
  readonly dayMinutes: number;
  readonly monthEur: number;
  readonly requireTap: boolean;
  /** Extra names for the speech recognition (people, machines, clients). */
  readonly vocabulary: readonly string[];
  readonly voiceName: string;
}

function intIn(raw: string | undefined, min: number, max: number, fallback: number): number {
  const text = raw?.trim();
  if (text === undefined || text === "" || !/^\d+$/.test(text)) return fallback;
  const value = Number(text);
  return value >= min && value <= max ? value : fallback;
}

function numIn(raw: string | undefined, min: number, max: number, fallback: number): number {
  const text = raw?.trim();
  if (text === undefined || text === "" || !/^\d+(\.\d+)?$/.test(text)) return fallback;
  const value = Number(text);
  return value >= min && value <= max ? value : fallback;
}

export function readCallConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CallConfig {
  const key = env.GEMINI_VOICE_API_KEY?.trim() ?? "";
  const voice = env.ATLAS_CALL_VOICE?.trim() ?? "";
  return {
    apiKey: key === "" || /\s/.test(key) ? null : key,
    maxMinutes: intIn(env.ATLAS_CALL_MAX_MINUTES, 1, 120, DEFAULTS.maxMinutes),
    dayMinutes: intIn(env.ATLAS_CALL_DAY_MINUTES, 1, 1440, DEFAULTS.dayMinutes),
    monthEur: numIn(env.ATLAS_CALL_MONTH_EUR, 0, 1000, DEFAULTS.monthEur),
    requireTap: env.ATLAS_CALL_DECISIONS_REQUIRE_TAP?.trim().toLowerCase() !== "false",
    vocabulary: (env.ATLAS_CALL_VOCABULARY ?? "")
      .split(",")
      .map((term) => term.trim())
      .filter((term) => term !== ""),
    voiceName: /^[A-Za-z0-9_-]{1,64}$/.test(voice) ? voice : callLanguage().voice.name,
  };
}
