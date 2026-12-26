"use server";

/**
 * API key lifecycle for the settings page: create (plaintext shown once) and revoke.
 *
 * Same four-step shape as `src/actions/projects.ts`:
 *   1. `getAdminUser()` — the authoritative gate.
 *   2. Zod on the untrusted client input.
 *   3. The cookie-backed Supabase client, so the write is still subject to RLS (docs/01 §5).
 *   4. `revalidatePath('/settings')` so the table reflects the write immediately.
 *
 * Key generation and hashing reuse `src/lib/crypto/{tokens,hash}.ts` — the exact helpers the
 * `/api/*` machine-auth path (`src/lib/auth/api-keys.ts`) uses to verify a key, so a key minted
 * here is guaranteed to authenticate the same way docs/02 §1.2 describes.
 *
 * Revocation is just `api_keys.revoked_at` — routes look up by hash and reject revoked keys
 * immediately, which is what makes a rotation effective without a redeploy.
 *
 * Every key made here is a **global** key: it authorises by scope on /api/webhooks/ingest and
 * /api/agent/*, bypassing mandates, and exists only for the Hermes profiles for now (the form
 * says so and wants it acknowledged). Its creation is audited by the database, not here (migration
 * 081): an AFTER INSERT trigger on `api_keys` writes one
 * `api_key.global_create` row (the owner as actor, since this insert runs on their cookie session; name,
 * prefix, scopes) in the same transaction as the key, so no writer can skip it and no service-role
 * call is needed (`append_audit` is service_role-only). "Parar tudo" suspends these keys
 * (`suspended_at`, migration 080) until "Reativar chaves globais".
 */
import { tr } from "@/i18n/pages";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { apiScopeSchema } from "@/lib/contracts/common";
import { hashApiKey } from "@/lib/crypto/hash";
import { apiKeyPrefix, generateApiKey } from "@/lib/crypto/tokens";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import { dbErrorMessage } from "@/lib/db/error-message";

export type ActionErrorCode = "unauthorized" | "validation_failed" | "not_found" | "internal_error";

export type ActionError = {
  readonly code: ActionErrorCode;
  readonly message: string;
  readonly details?: unknown;
};

export type ActionResult =
  { readonly ok: true } | { readonly ok: false; readonly error: ActionError };

export type CreateApiKeyResult =
  | { readonly ok: true; readonly id: string; readonly key: string; readonly prefix: string }
  | { readonly ok: false; readonly error: ActionError };

const SETTINGS_PATH = "/settings";

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

const UNAUTHORIZED = tr("Admin session required.");

/** `{ fieldErrors }`, the same flattening `src/actions/projects.ts` uses. */
const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

const createApiKeySchema = z.object({
  // docs/01 §3 comment on api_keys.name: 'make', 'n8n', 'hermes:dev', 'atlas' — free text, not
  // a database enum, but the create form offers those as suggestions (docs/02 §1.2 "source").
  name: z.string().trim().min(1, tr("Enter a name.")).max(100, tr("Maximum 100 characters.")),
  scopes: z
    .array(apiScopeSchema)
    .min(1, tr("Choose at least one scope."))
    .max(apiScopeSchema.options.length),
});

/**
 * Mints a new machine credential. Returns the plaintext key exactly once — the caller must
 * render it and never persist or log it; only the hash and an 8-char prefix reach the database.
 */
export async function createApiKey(name: string, scopes: string[]): Promise<CreateApiKeyResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = createApiKeySchema.safeParse({ name, scopes });
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid data."),
        details: flatten(parsed.error),
      },
    };
  }

  const rawKey = generateApiKey();
  const keyHash = hashApiKey(rawKey);
  const prefix = apiKeyPrefix(rawKey);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("api_keys")
    .insert({
      name: parsed.data.name,
      key_hash: keyHash,
      key_prefix: prefix,
      scopes: parsed.data.scopes,
    })
    .select("id")
    .maybeSingle();

  if (error !== null)
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
  if (data === null) {
    return {
      ok: false,
      error: { code: "internal_error", message: tr("Could not create the key.") },
    };
  }

  revalidatePath(SETTINGS_PATH);
  return { ok: true, id: data.id, key: rawKey, prefix };
}

const revokeApiKeySchema = z.object({ id: z.uuid() });

/**
 * Revokes a key immediately. `/api/*` machine auth (`src/lib/auth/api-keys.ts`) rejects any key
 * with a non-null `revoked_at`, so this takes effect on the very next request — no redeploy.
 */
export async function revokeApiKey(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = revokeApiKeySchema.safeParse({ id });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid key."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", parsed.data.id)
    .is("revoked_at", null)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) {
    return fail("not_found", tr("Key not found or already revoked."));
  }

  revalidatePath(SETTINGS_PATH);
  return { ok: true };
}
