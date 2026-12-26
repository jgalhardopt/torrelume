/**
 * The `BidiGenerateContentSetup` the token locks (docs/02 §11.1, ADR-0029 A2),
 * in the shape the live API accepts.
 *
 * Every field is set here and the token carries the whole setup with no `fieldMask`, so the
 * browser's own setup is ignored except the session-resumption handle (measured). Nothing in
 * this file takes a value from the browser.
 */
import { appName } from "@/i18n/config";
import { tr } from "@/i18n/voice";
import { CALL_MODEL } from "./call-contract";
import { COMPRESSION_TRIGGER_TOKENS, VAD_SILENCE_MS } from "./config";
import { callLanguage } from "./lang";
import { TOOL_DECLARATIONS } from "./tools/registry";

/** The product's own names, always in the recognition vocabulary. */
export const productVocabulary = (): string[] => [
  appName(),
  "Atlas",
  "Hermes",
  tr("Sentinel"),
  tr("Mail"),
];
export const VOCABULARY_MAX = 100;
const TERM_MAX = 60;

/**
 * The product's names, the instance's own (`ATLAS_CALL_VOCABULARY`), then projects and
 * organizations: deduplicated, bounded (count and length).
 */
export function buildVocabulary(
  names: readonly string[],
  configured: readonly string[] = [],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...productVocabulary(), ...configured, ...names]) {
    const term = raw
      .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (term === "" || term.length > TERM_MAX) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= VOCABULARY_MAX) break;
  }
  return out;
}

export interface SetupInput {
  readonly systemInstruction: string;
  /** Empty → no `customVocabulary` key at all (the mint's fallback, see `token.ts`). */
  readonly vocabulary: readonly string[];
  /** Default: the language's voice. */
  readonly voiceName?: string;
}

export function buildSetup(input: SetupInput): Record<string, unknown> {
  const { voice } = callLanguage();
  return {
    model: `models/${CALL_MODEL}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voiceName ?? voice.name } },
        languageCode: voice.language,
      },
    },
    systemInstruction: { parts: [{ text: input.systemInstruction }] },
    tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
    sessionResumption: {},
    // A safety net only: a low trigger forgets the call and saves less (A2).
    contextWindowCompression: {
      triggerTokens: COMPRESSION_TRIGGER_TOKENS,
      slidingWindow: {},
    },
    inputAudioTranscription:
      input.vocabulary.length > 0 ? { customVocabulary: [...input.vocabulary] } : {},
    outputAudioTranscription: {},
    realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: VAD_SILENCE_MS } },
    // A2: every session may be (re)built from text history. A first session sends an empty
    // `clientContent` with `turnComplete: true` before audio.
    historyConfig: { initialHistoryInClientContent: true },
  };
}
