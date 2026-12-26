"use server";

import { tr } from "@/i18n/manual";
import type { ActionError } from "@/actions/projects";
import { loadHelpSections } from "@/lib/manual";
import type { HelpSection } from "@/lib/manual/types";
import { getAdminUser } from "@/lib/supabase/session";

export type LoadHelpResult =
  | { readonly ok: true; readonly sections: readonly HelpSection[] }
  | { readonly ok: false; readonly error: ActionError };

/**
 * The help dialog's text, read when the dialog opens: the dialog is on every page, so the manual
 * must not travel with the page's scripts.
 */
export async function loadHelp(): Promise<LoadHelpResult> {
  if ((await getAdminUser()) === null) {
    return { ok: false, error: { code: "unauthorized", message: tr("Admin session required.") } };
  }
  return { ok: true, sections: await loadHelpSections() };
}
