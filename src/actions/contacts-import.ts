"use server";

/**
 * ADR-0027 A4 — "Importar" on `/contactos`: a Google Contacts CSV or a vCard file.
 *
 * The browser reads and parses the file (`src/lib/crm/import.ts`) and never sends it: it asks for
 * the snapshot (`getImportSnapshot`) to show the preview, then sends the rows the owner ticked in
 * batches well under the 1 MB Server Action limit (`batchRows`). Each batch is validated again
 * here, re-normalised, re-planned against a fresh read and written (`applyImport`), so the
 * browser's plan is never trusted and the same file twice creates nobody the second time.
 *
 * The house shape: the admin gate, Zod, the cookie client (RLS). Logs carry counts only: no
 * name, address, phone or note ever reaches a log line.
 */
import { tr } from "@/i18n/crm";
import { z } from "zod";

import { fail, invalid, UNAUTHORIZED, type Failure } from "@/lib/crm/action-kit";
import { IMPORT_BATCH_MAX, type ImportRow, type ImportSnapshot } from "@/lib/crm/import";
import { applyImport, type ImportOutcome } from "@/lib/crm/import-apply";
import { supabaseImportStore } from "@/lib/crm/import-store";
import { normaliseEmail, normalisePhone } from "@/lib/crm/normalise";
import {
  CONTACT_NAME_MAX,
  EMAILS_MAX,
  JOB_TITLE_MAX,
  NOTES_MAX,
  ORG_NAME_MAX,
  PHONES_MAX,
  TAG_MAX,
  TAGS_MAX,
} from "@/lib/crm/schema";
import { log } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

export type ImportSnapshotResult =
  { readonly ok: true; readonly snapshot: ImportSnapshot } | Failure;
export type ApplyImportResult = ({ readonly ok: true } & ImportOutcome) | Failure;

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === null || value.length === 0 ? null : value));

/** Every bound is the table's; addresses and phones are tidied again, the unusable dropped. */
const importRowSchema = z.object({
  key: z.string().max(20),
  name: z.string().trim().min(1).max(CONTACT_NAME_MAX),
  job_title: nullableText(JOB_TITLE_MAX),
  organization: nullableText(ORG_NAME_MAX),
  emails: z
    .array(z.string().max(320))
    .max(EMAILS_MAX)
    .transform((list) => [
      ...new Set(list.map(normaliseEmail).filter((v): v is string => v !== null)),
    ]),
  phones: z
    .array(z.string().max(60))
    .max(PHONES_MAX)
    .transform((list) => list.map(normalisePhone).filter((v): v is string => v !== null)),
  notes: nullableText(NOTES_MAX),
  tags: z.array(z.string().trim().min(1).max(TAG_MAX)).max(TAGS_MAX),
});

const applyInputSchema = z.object({
  rows: z.array(importRowSchema).min(1).max(IMPORT_BATCH_MAX),
  keep_tags: z.boolean().default(true),
  /**
   * `snapshotCutoff` of the preview's read: phone and name matches see only people created up to
   * then (not those an earlier batch of this run created). Absent: everyone.
   */
  known_until: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type ApplyImportInput = z.input<typeof applyInputSchema>;

/** What torrelume has, for the preview in the browser: no notes text, only whether there are notes. */
export async function getImportSnapshot(): Promise<ImportSnapshotResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  try {
    const snapshot = await supabaseImportStore(await createClient()).readSnapshot();
    return { ok: true, snapshot };
  } catch {
    return fail("internal_error", tr("Could not read the contacts."));
  }
}

/** One batch of the rows the owner ticked. */
export async function applyContactImport(input: ApplyImportInput): Promise<ApplyImportResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = applyInputSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error, tr("Invalid import rows."));

  const rows: ImportRow[] = parsed.data.rows.map((row) => ({ ...row, issues: [] }));
  const store = supabaseImportStore(await createClient());
  const outcome = await applyImport(store, rows, {
    keepTags: parsed.data.keep_tags,
    ...(parsed.data.known_until === undefined ? {} : { matchCutoff: parsed.data.known_until }),
  });
  log("info", "crm.import.batch", {
    rows: rows.length,
    created: outcome.created,
    updated: outcome.updated,
    unchanged: outcome.skipped.unchanged,
    conflict: outcome.skipped.conflict,
    failed: outcome.skipped.failed,
    emails_not_saved: outcome.emailsNotSaved,
  });
  return { ok: true, ...outcome };
}
