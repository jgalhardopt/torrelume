"use server";

/**
 * ADR-0026 D3, amendment A4 — Definições → Correio → Resumo agendado.
 *
 * The house four steps (`src/actions/llm-settings.ts`): `getAdminUser()`, Zod on the input, the
 * cookie client so RLS still decides, `revalidatePath('/settings')`. The setting lives in
 * `app_settings` (`mail_digest`); it names accounts, folders, times and weekdays, never a scope (a
 * digest is headers only, D3). An account must be one the owner allowed for Atlas: the run would be
 * refused for any other (migration 116), so it is refused here first, with a plain message.
 */
import { tr } from "@/i18n/mail";
import { revalidatePath } from "next/cache";

import type { Json } from "@/lib/db/types";
import {
  MAIL_DIGEST_SETTING_KEY,
  mailDigestSettingsSchema,
  type MailDigestSettingsInput,
} from "@/lib/mail/digest-settings";
import { setAppSetting } from "@/lib/settings/store";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionErrorCode, ActionResult } from "./projects";

const SETTINGS_PATH = "/settings";
const UNAUTHORIZED = tr("Admin session required.");

const GENERIC_INVALID = tr("Invalid scheduled digest: check the accounts, times and days.");
/** One fixed message per field (never Zod's English text). */
const FIELD_MESSAGES: Readonly<Record<string, string>> = {
  account_ids: tr("Choose at least one account (up to 10)."),
  times: tr("Invalid times: use HH:MM, 1 to 6 times."),
  weekdays: tr("Choose at least one day."),
  folders: tr("Invalid folders: 1 to 5, for example INBOX."),
};

const fail = (code: ActionErrorCode, message: string): ActionResult => ({
  ok: false,
  error: { code, message },
});

export async function saveMailDigestSettings(
  input: MailDigestSettingsInput,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = mailDigestSettingsSchema.safeParse(input);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    return fail("validation_failed", FIELD_MESSAGES[field] ?? GENERIC_INVALID);
  }
  const settings = parsed.data;

  if (settings.account_ids.length > 0) {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase
        .from("mail_agent_accounts")
        .select("account_id")
        .in("account_id", settings.account_ids);
      if (error !== null) throw new Error(error.message);
      const allowed = new Set((data ?? []).map((row) => row.account_id));
      if (settings.account_ids.some((id) => !allowed.has(id))) {
        return fail(
          "validation_failed",
          tr("You can only choose accounts that Atlas can read (Mail → Accounts)."),
        );
      }
    } catch (error) {
      console.error(
        `torrelume mail digest: account check failed — ${error instanceof Error ? error.message : String(error)}`,
      );
      return fail("internal_error", tr("Could not check the accounts. Try again."));
    }
  }

  try {
    await setAppSetting(MAIL_DIGEST_SETTING_KEY, settings as unknown as Json, admin.id);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "torrelume mail digest: write failed");
    return fail("internal_error", tr("Could not save the scheduled digest. Try again."));
  }

  revalidatePath(SETTINGS_PATH);
  return { ok: true };
}
