"use server";

/**
 * Settings → Modelos server actions (ADR-0010).
 *
 * Same four-step shape as `src/actions/settings.ts`:
 *   1. `getAdminUser()` — the authoritative gate.
 *   2. Zod on the untrusted client input (`llmTriageSettingsSchema`).
 *   3. The cookie-backed Supabase client, so the write is still subject to RLS (docs/01 §5).
 *   4. `revalidatePath('/settings')` so the panel reflects the write immediately.
 *
 * An API key never enters or leaves this module: a setting names a provider and a model, the key
 * stays in the environment. `providerKeyPresent()` answers a boolean and nothing more, and
 * `testLlmModel` returns at most `SAMPLE_MAX_CHARS` of the model's own reply.
 */
import { tr } from "@/i18n/atlas";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { Json } from "@/lib/db/types";
import { catalogProvider } from "@/lib/llm/catalog";
import { providerKeyPresent } from "@/lib/llm/env";
import { estimateCostUsd } from "@/lib/llm/pricing";
import { createProvider } from "@/lib/llm/triage";
import { LlmError, type LlmErrorKind } from "@/lib/llm/types";
import {
  LLM_TRIAGE_SETTING_KEY,
  llmChoiceSchema,
  llmTriageSettingsSchema,
  type LlmChoice,
  type LlmProviderId,
  type LlmTriageSettings,
} from "@/lib/settings/llm";
import { invalidateTriageSettingsCache, setAppSetting } from "@/lib/settings/store";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionErrorCode, ActionResult } from "./projects";

export type TestLlmModelResult =
  | {
      readonly ok: true;
      readonly latencyMs: number;
      readonly tokensIn: number;
      readonly tokensOut: number;
      readonly costUsd: number | null;
      /** First ~120 chars of the model's JSON reply, for the owner's eyes only. */
      readonly sample: string;
    }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

const SETTINGS_PATH = "/settings";
const SAMPLE_MAX_CHARS = 120;

const UNAUTHORIZED = tr("Admin session required.");

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/** `{ fieldErrors }`, the same flattening `src/actions/settings.ts` uses. */
const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

/**
 * A chain that names a provider with no key in the environment would make every triage fail on
 * the next webhook, so it is refused here rather than at 03:00. The message names the missing
 * env var (a variable name, never a value) so the owner knows what to add in the hosting panel.
 */
function missingKeyMessage(provider: LlmProviderId): string | null {
  if (providerKeyPresent(provider)) return null;
  const entry = catalogProvider(provider);
  return tr("No key for {label}: set {envKey} in the environment before choosing this provider.", {
    label: entry.label,
    envKey: entry.envKey,
  });
}

/** Persist the triage chain (`app_settings` row `llm.triage`); validated with `llmTriageSettingsSchema`. */
export async function updateLlmTriageSettings(input: LlmTriageSettings): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = llmTriageSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid model settings."), flatten(parsed.error));
  }

  const chain = parsed.data;
  const providers: LlmProviderId[] =
    chain.fallback === null
      ? [chain.primary.provider]
      : [chain.primary.provider, chain.fallback.provider];

  for (const provider of providers) {
    const message = missingKeyMessage(provider);
    if (message !== null) return fail("validation_failed", message);
  }

  try {
    // `value` is a jsonb column; the chain is a plain object of strings/null by construction.
    await setAppSetting(LLM_TRIAGE_SETTING_KEY, chain as unknown as Json, admin.id);
  } catch (error) {
    // The store's "torrelume settings: failed to write … — <raw>" goes to the log, not the screen.
    console.error(
      error instanceof Error
        ? error.message
        : `torrelume settings: write failed — ${String(error)}`,
    );
    return fail("internal_error", tr("Could not save the model settings. Try again shortly."));
  }

  invalidateTriageSettingsCache();
  revalidatePath(SETTINGS_PATH);
  return { ok: true };
}

/** The smallest prompt that still proves the key, the endpoint and JSON mode all work. */
const TEST_PROMPT = {
  system: tr("Reply with JSON only."),
  user: tr('Return {"ok": true, "model": "<your name>"}'),
};
/**
 * 1024, not 60: this is the same reasoning-model trap the triage path
 * hit. `deepseek-flash` spends a few hundred tokens thinking before emitting
 * `{"ok":true}`, and at 60 the budget ran out, the content was empty and the
 * panel blamed the key.
 */
const TEST_OPTS = { maxTokens: 1024, temperature: 0, timeoutMs: 15_000 };

const ERROR_MESSAGES: Readonly<Record<LlmErrorKind, string>> = {
  auth: tr("The provider rejected the key (401/403). Check the key in the environment."),
  rate_limit: tr("Rate limit reached (429). Try again shortly."),
  timeout: tr("The provider did not respond within 15 s."),
  invalid_json: tr("The provider's response was not JSON."),
  truncated: tr("The model spent the token budget reasoning. Increase maxTokens."),
  schema: tr("The provider's response did not match the expected contract."),
};

/** One tiny JSON completion against `choice` with the env key; nothing is persisted. */
export async function testLlmModel(choice: LlmChoice): Promise<TestLlmModelResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = llmChoiceSchema.safeParse(choice);
  if (!parsed.success) {
    return {
      ok: false,
      error: { code: "validation_failed", message: tr("Invalid provider or model.") },
    };
  }

  const { provider, model } = parsed.data;
  const missing = missingKeyMessage(provider);
  if (missing !== null) {
    return { ok: false, error: { code: "validation_failed", message: missing } };
  }

  const startedAt = Date.now();
  try {
    const client = createProvider(provider, model);
    const result = await client.completeJson(TEST_PROMPT, TEST_OPTS);
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      tokensIn: result.usage.input,
      tokensOut: result.usage.output,
      costUsd: estimateCostUsd(provider, result.usage, client.model),
      sample: result.text.trim().slice(0, SAMPLE_MAX_CHARS),
    };
  } catch (error) {
    if (error instanceof LlmError) {
      return { ok: false, error: { code: error.kind, message: ERROR_MESSAGES[error.kind] } };
    }
    return {
      ok: false,
      error: {
        code: "internal_error",
        message: tr("Unexpected error while contacting the provider."),
      },
    };
  }
}
