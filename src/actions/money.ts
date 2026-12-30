"use server";

/**
 * The money of a project (ADR-0032 D5): what it is worth, and its income and costs. Read and written in the
 * session of whoever asks: the row rules let the owner through, and people who were given Money on that project.
 * The service role has no right on these tables, so nothing here could fall back on it.
 *
 * It is a record, not invoicing software. Changes are audited by the database without the amounts, they are
 * not in Realtime, and nothing of them goes into a task's history.
 */
import { tr } from "@/i18n/people";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { LARGEST_AMOUNT, MONEY_KINDS, MONEY_STATUSES } from "@/lib/money/totals";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser, getPerson } from "@/lib/supabase/session";
import type { ActionErrorCode, ActionResult } from "./projects";

type Failure = Extract<ActionResult, { ok: false }>;
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});
const UNAUTHORIZED = tr("Sign in again.");

const SUMMARY = "currency, agreed_value, note_md";
const LINE = "id, kind, status, label, amount, issued_on, due_on, paid_on, document_url";

export interface MoneySummary {
  readonly currency: string;
  readonly agreed_value: number | null;
  readonly note_md: string;
}
export interface MoneyLine {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly label: string;
  readonly amount: number;
  readonly issued_on: string | null;
  readonly due_on: string | null;
  readonly paid_on: string | null;
  readonly document_url: string | null;
}
export type ProjectMoneyResult =
  | {
      readonly ok: true;
      /** Null: nothing was written down yet. */
      readonly summary: MoneySummary | null;
      readonly lines: readonly MoneyLine[];
      /** How many notes and reports are filed under Money. */
      readonly notes: number;
      readonly reports: number;
    }
  | Failure;

export async function getProjectMoney(projectId: string): Promise<ProjectMoneyResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const id = uuidSchema.safeParse(projectId);
  if (!id.success) return fail("validation_failed", tr("Invalid project."));
  const supabase = await createClient();
  const filed = (table: "project_notes" | "reports") =>
    supabase
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("project_id", id.data)
      .eq("is_money", true);
  const [summary, lines, notes, reports] = await Promise.all([
    supabase.from("project_money").select(SUMMARY).eq("project_id", id.data).maybeSingle(),
    supabase
      .from("project_money_lines")
      .select(LINE)
      .eq("project_id", id.data)
      .order("created_at", { ascending: true })
      .limit(1000),
    filed("project_notes"),
    filed("reports"),
  ]);
  if (summary.error !== null) return fail("internal_error", dbErrorMessage(summary.error));
  if (lines.error !== null) return fail("internal_error", dbErrorMessage(lines.error));
  if (notes.error !== null) return fail("internal_error", dbErrorMessage(notes.error));
  if (reports.error !== null) return fail("internal_error", dbErrorMessage(reports.error));
  return {
    ok: true,
    summary: summary.data,
    lines: lines.data ?? [],
    notes: notes.count ?? 0,
    reports: reports.count ?? 0,
  };
}

const summarySchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  agreed_value: z.number().min(0).max(LARGEST_AMOUNT).nullable(),
  note_md: z.string().max(8000),
});

export async function saveProjectMoney(
  projectId: string,
  input: MoneySummary,
): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const id = uuidSchema.safeParse(projectId);
  const parsed = summarySchema.safeParse(input);
  if (!id.success || !parsed.success) {
    return fail("validation_failed", tr("Check the value and the currency."));
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_money")
    .upsert({ project_id: id.data, ...parsed.data }, { onConflict: "project_id" })
    .select("project_id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Invalid project."));
  return { ok: true };
}

const dateSchema = z.iso.date().nullable();
const lineSchema = z
  .object({
    kind: z.enum(MONEY_KINDS),
    status: z.enum(MONEY_STATUSES),
    label: z.string().trim().min(1).max(200),
    amount: z
      .number()
      .min(-LARGEST_AMOUNT)
      .max(LARGEST_AMOUNT)
      .refine((amount) => Math.round(amount * 100) !== 0),
    issued_on: dateSchema,
    due_on: dateSchema,
    paid_on: dateSchema,
    document_url: z
      .string()
      .max(2048)
      .regex(/^https:\/\/[^\s<>"]+$/)
      .nullable(),
  })
  // The database says so too: a day of payment on something that is not paid.
  .refine((line) => line.paid_on === null || line.status === "paid");
export type MoneyLineInput = z.input<typeof lineSchema>;

/** Adds a line, or changes one (`id`). A negative amount is a credit note or a refund. */
export async function saveMoneyLine(
  projectId: string,
  id: string | null,
  input: MoneyLineInput,
): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const ids = z
    .object({ project: uuidSchema, line: uuidSchema.nullable() })
    .safeParse({ project: projectId, line: id });
  const parsed = lineSchema.safeParse(input);
  if (!ids.success || !parsed.success) {
    return fail(
      "validation_failed",
      tr(
        "Check the line: a name, an amount that is not zero, and an https:// link if there is one.",
      ),
    );
  }
  const supabase = await createClient();
  const { data, error } =
    ids.data.line === null
      ? await supabase
          .from("project_money_lines")
          .insert({ project_id: ids.data.project, ...parsed.data })
          .select("id")
      : await supabase
          .from("project_money_lines")
          .update(parsed.data)
          .eq("id", ids.data.line)
          .eq("project_id", ids.data.project)
          .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("This line is no longer there."));
  return { ok: true };
}

export async function deleteMoneyLine(id: string): Promise<ActionResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("This line is no longer there."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_money_lines")
    .delete()
    .eq("id", parsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("This line is no longer there."));
  return { ok: true };
}

export type MoneySwitchResult = { readonly ok: true; readonly on: boolean } | Failure;

/** Whether Atlas may read money, for the person it is answering (ADR-0032 D5a). The owner's switch. */
export async function setAtlasMoney(allowed: boolean): Promise<MoneySwitchResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  if (typeof allowed !== "boolean") return fail("validation_failed", tr("Invalid access."));
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("atlas_money_access", { p_allowed: allowed });
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  // No key changed: either it was so already, or Atlas has none to give this to.
  if (allowed && data === 0) {
    const { count } = await supabase
      .from("api_keys")
      .select("id", { count: "exact", head: true })
      .contains("scopes", ["money:read"])
      .is("revoked_at", null);
    if ((count ?? 0) === 0) return fail("not_found", tr("Atlas has no active key yet."));
  }
  return { ok: true, on: allowed };
}
