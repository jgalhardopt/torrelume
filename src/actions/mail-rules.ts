"use server";

/**
 * ADR-0028 D6 — Correio rules, admin side: list, create, edit, order, delete, "Aplicar
 * agora" (a run over new mail, as the timer does) and "Aplicar às mensagens existentes" (one rule
 * over the newest 500 INBOX messages). The run itself is `src/lib/mail/rules.ts`, with the service
 * role (it writes tags and cursors for every account), behind this admin gate.
 */
import { tr } from "@/i18n/mail";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { loadAllMailCredentials } from "@/lib/mail/accounts";
import { applyRuleToRecent, runMailRules, type MailRule, type RulesCounts } from "@/lib/mail/rules";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode, ActionResult } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

export type RulesResult = { readonly ok: true; readonly rules: readonly MailRule[] } | Failure;
export type RuleSaveResult = { readonly ok: true; readonly id: string } | Failure;
export type RunResult =
  { readonly ok: true; readonly counts: RulesCounts & { busy?: true } } | Failure;

const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z.string().trim().max(max).nullable().default(null),
  );

/** Mirrors migration 108's checks (110 for the project link), with Portuguese messages. */
const ruleInputSchema = z
  .object({
    name: z.string().trim().min(1, tr("Name the rule.")).max(60, tr("Name too long.")),
    enabled: z.boolean().default(true),
    account_id: uuidSchema.nullable().default(null),
    match: z.enum(["all", "any"]).default("all"),
    from_contains: optionalText(200),
    to_contains: optionalText(200),
    subject_contains: optionalText(200),
    has_attachment: z.boolean().nullable().default(null),
    tag_id: uuidSchema.nullable().default(null),
    mark_read: z.boolean().default(false),
    move_to: optionalText(1000),
    /** "ligar ao projeto" (ADR-0028 D6): a match becomes an email on this project. */
    link_project_id: uuidSchema.nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (!v.from_contains && !v.to_contains && !v.subject_contains && v.has_attachment === null) {
      ctx.addIssue({
        code: "custom",
        path: ["from_contains"],
        message: tr("Add at least one condition."),
      });
    }
    if (!v.tag_id && !v.mark_read && !v.move_to && !v.link_project_id) {
      ctx.addIssue({ code: "custom", path: ["tag_id"], message: tr("Add at least one action.") });
    }
    if (v.move_to && v.account_id === null) {
      ctx.addIssue({
        code: "custom",
        path: ["move_to"],
        message: tr("Move only for a chosen account (folders belong to each account)."),
      });
    }
  });
export type RuleInput = z.input<typeof ruleInputSchema>;

export async function listMailRules(): Promise<RulesResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mail_rules")
    .select("*")
    .order("sort_order")
    .order("created_at");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true, rules: data ?? [] };
}

export async function saveMailRule(id: string | null, input: RuleInput): Promise<RuleSaveResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = ruleInputSchema.safeParse(input);
  if (!parsed.success)
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid rule."));
  const supabase = await createClient();
  if (id === null) {
    const { data: last } = await supabase
      .from("mail_rules")
      .select("sort_order")
      .order("sort_order", { ascending: false })
      .limit(1);
    const sort_order = (last?.[0]?.sort_order ?? -1) + 1;
    const { data, error } = await supabase
      .from("mail_rules")
      .insert({ ...parsed.data, sort_order })
      .select("id")
      .maybeSingle();
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
    if (data === null) return fail("internal_error", tr("Could not create the rule."));
    return { ok: true, id: data.id };
  }
  const idParsed = uuidSchema.safeParse(id);
  if (!idParsed.success) return fail("validation_failed", tr("Invalid rule."));
  const { data, error } = await supabase
    .from("mail_rules")
    .update(parsed.data)
    .eq("id", idParsed.data)
    .select("id");
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Rule not found."));
  return { ok: true, id: idParsed.data };
}

export async function setMailRuleEnabled(id: string, enabled: boolean): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid rule."));
  const supabase = await createClient();
  if (enabled) {
    // ADR-0028 A6 — a rule whose only tag or project was deleted has no action and stays
    // off until edited (the database check would refuse it too, with a less useful message).
    const { data: rule, error: readError } = await supabase
      .from("mail_rules")
      .select("tag_id, mark_read, move_to, link_project_id")
      .eq("id", parsed.data)
      .maybeSingle();
    if (readError !== null) return fail("internal_error", dbErrorMessage(readError));
    if (rule === null) return fail("not_found", tr("Rule not found."));
    if (!rule.tag_id && !rule.mark_read && !rule.move_to && !rule.link_project_id) {
      return fail(
        "validation_failed",
        tr("This rule has no action: edit it and give it one first."),
      );
    }
  }
  const { error } = await supabase.from("mail_rules").update({ enabled }).eq("id", parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

export async function deleteMailRule(id: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid rule."));
  const supabase = await createClient();
  const { error } = await supabase.from("mail_rules").delete().eq("id", parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** The rules in this order (ids in the new order). */
export async function reorderMailRules(ids: readonly string[]): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = z.array(uuidSchema).max(200).safeParse(ids);
  if (!parsed.success) return fail("validation_failed", tr("Invalid order."));
  const supabase = await createClient();
  // One statement: a lost connection leaves the old order or the new one, never a mix.
  const { error } = await supabase.rpc("mail_rules_reorder", { p_ids: parsed.data });
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  return { ok: true };
}

/** A run over new INBOX mail now, as the 5-minute timer does (Correio calls it when it opens). */
export async function runMailRulesNow(): Promise<RunResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  try {
    return { ok: true, counts: await runMailRules({ db: createServiceClient() }) };
  } catch {
    return fail("internal_error", tr("Could not apply the rules."));
  }
}

/** "Aplicar às mensagens existentes": one rule over the newest 500 INBOX messages of its account(s). */
export async function applyMailRuleToExisting(id: string): Promise<RunResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid rule."));
  const db = createServiceClient();
  const { data: rule, error } = await db
    .from("mail_rules")
    .select("*")
    .eq("id", parsed.data)
    .maybeSingle();
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (rule === null) return fail("not_found", tr("Rule not found."));
  try {
    const { credentials } = await loadAllMailCredentials();
    return { ok: true, counts: await applyRuleToRecent(db, rule, credentials) };
  } catch {
    return fail("internal_error", tr("Could not apply the rule."));
  }
}
