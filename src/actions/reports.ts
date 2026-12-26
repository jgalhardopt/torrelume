"use server";

/**
 * ADR-0021 D6 — the project card's "Relatórios" tab: reports are rows torrelume renders
 * itself (migration 041), so a report can never drift from what was recorded.
 *
 * Two reads, both on the admin's cookie session (RLS `admin_all` on reports), both behind
 * `getAdminUser()`:
 *   - `listProjectReports` — every version of every report of one project, metadata only (a body
 *     is up to 200 000 characters, so the list never carries one);
 *   - `getReport` — one version with its body, rendered by the safe markdown renderer
 *     (`src/lib/markdown`, React elements only, never raw HTML).
 */
import { tr } from "@/i18n/work";
import { z } from "zod";

import { isoDatetimeSchema, uuidSchema } from "@/lib/contracts/common";
import {
  REPORT_TITLE_MAX,
  reportAuthorKindSchema,
  reportSchema,
  type Report,
} from "@/lib/contracts/report";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
/** A project with more versions than this shows the newest ones (and says so). */
const LIST_LIMIT = 300;

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

/** One version, without its body. */
export type ReportMeta = Omit<Report, "body_md">;

export type ListReportsResult =
  | { readonly ok: true; readonly reports: readonly ReportMeta[]; readonly truncated: boolean }
  | Failure;

export type GetReportResult = { readonly ok: true; readonly report: Report } | Failure;

/** `reportSchema` without the body (Zod 4 cannot `.omit()` from a refined object). */
const metaSchema = z.object({
  id: uuidSchema,
  series_id: uuidSchema,
  version: z.number().int().min(1),
  project_id: uuidSchema,
  task_id: uuidSchema.nullable(),
  title: z.string().min(1).max(REPORT_TITLE_MAX),
  superseded_by: uuidSchema.nullable(),
  author_kind: reportAuthorKindSchema,
  author_agent_id: uuidSchema.nullable(),
  author_mandate_id: uuidSchema.nullable(),
  created_at: isoDatetimeSchema,
});

const META_COLUMNS =
  "id, series_id, version, project_id, task_id, title, superseded_by, author_kind, author_agent_id, author_mandate_id, created_at";

export async function listProjectReports(projectId: string): Promise<ListReportsResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(projectId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("reports")
    .select(META_COLUMNS)
    .eq("project_id", parsed.data)
    .order("created_at", { ascending: false })
    .order("version", { ascending: false })
    .limit(LIST_LIMIT + 1);

  if (error !== null) return fail("internal_error", tr("Could not read the reports."));

  const rows = data ?? [];
  const reports = rows.slice(0, LIST_LIMIT).flatMap((row) => {
    const checked = metaSchema.safeParse(row);
    return checked.success ? [checked.data] : [];
  });
  return { ok: true, reports, truncated: rows.length > LIST_LIMIT };
}

const getSchema = z.object({ reportId: uuidSchema, projectId: uuidSchema });

/**
 * One version with its body. The project id is part of the read so a report id from another
 * project's card never renders here.
 */
export async function getReport(projectId: string, reportId: string): Promise<GetReportResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = getSchema.safeParse({ projectId, reportId });
  if (!parsed.success) return fail("validation_failed", tr("Invalid report."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("reports")
    .select(`${META_COLUMNS}, body_md`)
    .eq("id", parsed.data.reportId)
    .eq("project_id", parsed.data.projectId)
    .maybeSingle();

  if (error !== null) return fail("internal_error", tr("Could not open the report."));
  if (data === null) return fail("not_found", tr("Report not found."));

  const checked = reportSchema.safeParse(data);
  if (!checked.success) return fail("internal_error", tr("Report has an unexpected format."));
  return { ok: true, report: checked.data };
}
