"use server";

/**
 * The agents of the install (Settings, Agents): who a task can be assigned to, delegated to, and who
 * a mandate is for. The same four steps as `./tags.ts`: the admin check, Zod, the cookie-backed
 * client (so RLS still applies), `revalidatePath`.
 *
 * An agent is never deleted, only switched off: tasks, mandates and the audit log point at its row.
 * Its slug never changes either, because keys and mandates are recorded under it.
 */
import { tr } from "@/i18n/pages";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  AGENT_SLUG,
  AGENT_SLUG_MAX,
  agentSlugFrom,
  isBuiltInAgent,
  isReservedAgentSlug,
} from "@/lib/agents/slug";
import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionErrorCode, ActionResult } from "./projects";

const UNIQUE_VIOLATION = "23505";

const fail = (code: ActionErrorCode, message: string): ActionResult => ({
  ok: false,
  error: { code, message },
});

const nameSchema = z.string().trim().min(1).max(80);
/** A Hermes profile is a name on the agent host; empty means the agent is not run by Hermes. */
const profileSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .or(z.literal(""));

const createSchema = z.object({
  name: nameSchema,
  slug: z.string().trim().max(AGENT_SLUG_MAX).regex(AGENT_SLUG).or(z.literal("")),
  kind: z.enum(["ai", "human"]),
  hermesProfile: profileSchema,
});
export type CreateAgentInput = z.input<typeof createSchema>;

const updateSchema = z.object({ id: uuidSchema, name: nameSchema, hermesProfile: profileSchema });
export type UpdateAgentInput = z.input<typeof updateSchema>;

/** One sentence for the first field that is wrong: the form has four. */
function invalid(error: z.ZodError): ActionResult {
  switch (error.issues[0]?.path[0]) {
    case "name":
      return fail("validation_failed", tr("Write a name, up to 80 characters."));
    case "slug":
      return fail(
        "validation_failed",
        tr("The slug takes lower-case letters, digits and single dashes, up to 40 characters."),
      );
    case "hermesProfile":
      return fail(
        "validation_failed",
        tr("The Hermes profile takes letters, digits, dots, dashes and underscores."),
      );
    default:
      return fail("validation_failed", tr("Choose AI agent or person."));
  }
}

/** Every page that offers agents: the lists, the panels, Sentinel and Settings. */
function revalidate(): void {
  revalidatePath("/", "layout");
}

export async function createAgent(input: CreateAgentInput): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", tr("Admin session required."));
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  const { name, kind, hermesProfile } = parsed.data;
  const slug = parsed.data.slug === "" ? agentSlugFrom(name) : parsed.data.slug;
  if (slug === "") {
    return fail("validation_failed", tr("Write a slug: the name has no letter to make one from."));
  }
  if (isReservedAgentSlug(slug)) {
    return fail(
      "validation_failed",
      tr("The slug “{slug}” is reserved. Choose another.", { slug }),
    );
  }

  const supabase = await createClient();
  const { error } = await supabase.from("agents").insert({
    slug,
    name,
    kind,
    hermes_profile: kind === "ai" && hermesProfile !== "" ? hermesProfile : null,
  });
  if (error !== null) {
    return error.code === UNIQUE_VIOLATION
      ? fail("validation_failed", tr("There is already an agent with the slug “{slug}”.", { slug }))
      : fail("internal_error", dbErrorMessage(error));
  }
  revalidate();
  return { ok: true };
}

/** The name and the Hermes profile; a person has no profile. */
export async function updateAgent(input: UpdateAgentInput): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", tr("Admin session required."));
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();
  const { data: agent, error: readError } = await supabase
    .from("agents")
    .select("kind")
    .eq("id", parsed.data.id)
    .maybeSingle();
  if (readError !== null) return fail("internal_error", dbErrorMessage(readError));
  if (agent === null) return fail("not_found", tr("Agent not found."));

  const { name, hermesProfile } = parsed.data;
  const { error } = await supabase
    .from("agents")
    .update({ name, hermes_profile: agent.kind === "ai" ? hermesProfile || null : null })
    .eq("id", parsed.data.id);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidate();
  return { ok: true };
}

export async function setAgentActive(id: string, active: boolean): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", tr("Admin session required."));
  if (!uuidSchema.safeParse(id).success || typeof active !== "boolean") {
    return fail("not_found", tr("Agent not found."));
  }

  const supabase = await createClient();
  const { data: agent, error: readError } = await supabase
    .from("agents")
    .select("slug")
    .eq("id", id)
    .maybeSingle();
  if (readError !== null) return fail("internal_error", dbErrorMessage(readError));
  if (agent === null) return fail("not_found", tr("Agent not found."));
  if (!active && isBuiltInAgent(agent.slug)) {
    return fail("validation_failed", tr("You and Atlas come with the install and stay active."));
  }

  const { error } = await supabase.from("agents").update({ active }).eq("id", id);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidate();
  return { ok: true };
}
