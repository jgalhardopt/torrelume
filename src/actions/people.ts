"use server";

/**
 * People, departments and what they may open (ADR-0032). The owner's only: every action asks
 * `getAdminUser()`, writes in the owner's session, and the database asks again.
 *
 * One step needs the service role: the account. Sign-up is closed, so only the auth server's admin
 * API can make one (`src/lib/people/account.ts`).
 */
import { tr } from "@/i18n/pages";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { normalizeEmail } from "@/app/(auth)/login/email-gate";
import { codeLength, DIGITS_FOR_PEOPLE } from "@/app/(auth)/login/login-guard";
import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { blockAccount, openAccount } from "@/lib/people/account";
import type { Directory } from "@/lib/people/directory";
import { loadDirectory } from "@/lib/people/load-directory";
import { presetOf } from "@/lib/people/presets";
import { isReleased } from "@/lib/people/released";
import { isAdminEmail } from "@/lib/supabase/routing";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionErrorCode, ActionResult } from "./projects";

type Failure = Extract<ActionResult, { ok: false }>;
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});
const UNAUTHORIZED = tr("Admin session required.");
const PATH = "/settings/people";
const UNIQUE_VIOLATION = "23505";

const nameSchema = z.string().trim().min(1).max(80);
const levelSchema = z.enum(["none", "read", "write"]);
const grantSchema = z
  .object({
    /** Exactly one of the two. */
    personId: uuidSchema.nullable(),
    teamId: uuidSchema.nullable(),
    /** Null: every project, future ones included. */
    projectId: uuidSchema.nullable(),
    lead: z.boolean(),
    work: levelSchema,
    docs: levelSchema,
    clients: levelSchema,
    money: levelSchema,
  })
  .refine((grant) => (grant.personId === null) !== (grant.teamId === null));
export type GrantInput = z.input<typeof grantSchema>;

export type DirectoryResult = { readonly ok: true; readonly directory: Directory } | Failure;

/** Everybody and what they were given, for the access of one project (the People page reads it itself). */
export async function getDirectory(): Promise<DirectoryResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  try {
    return { ok: true, directory: await loadDirectory() };
  } catch (error) {
    console.error(error);
    return fail("internal_error", tr("Could not read who has access."));
  }
}

/** Who had this address before: the People page asks whether it is the same person. */
export type Former = { readonly id: string; readonly name: string; readonly until: string };

export type InviteResult =
  { readonly ok: true; readonly id: string } | Failure | (Failure & { readonly former: Former });

const formerSchema = z.object({ id: uuidSchema, same: z.boolean() }).optional();

/**
 * Lets a person in. They see nothing until access is given, and sign in with a code by e-mail.
 *
 * An address whose access ended is not let in again without an answer: `former` names the account the
 * owner was asked about and says whether it is the same person. The same person gets that account back;
 * somebody else gets one of their own, and the old one keeps its name on what it wrote.
 */
export async function invitePerson(input: {
  readonly name: string;
  readonly email: string;
  readonly former?: { readonly id: string; readonly same: boolean } | undefined;
}): Promise<InviteResult> {
  const owner = await getAdminUser();
  if (owner === null) return fail("unauthorized", UNAUTHORIZED);
  const name = nameSchema.safeParse(input.name);
  if (!name.success) return fail("validation_failed", tr("Write a name, up to 80 characters."));
  const email = normalizeEmail(input.email);
  if (email === null || isReleased(email)) {
    return fail("validation_failed", tr("Write a valid e-mail address."));
  }
  const answer = formerSchema.safeParse(input.former);
  if (!answer.success) return fail("validation_failed", tr("Invalid person."));
  if (isAdminEmail(email, owner.email)) {
    return fail("validation_failed", tr("That is your own address."));
  }
  if (codeLength() < DIGITS_FOR_PEOPLE) {
    return fail(
      "validation_failed",
      tr(
        "Before you invite people, sign-in codes must have {digits} digits: set it in the auth server and in LOGIN_CODE_LENGTH.",
        { digits: String(DIGITS_FOR_PEOPLE) },
      ),
    );
  }

  const supabase = await createClient();
  const { data: known, error: readError } = await supabase
    .from("profiles")
    .select("id, role, name, closed_at")
    .eq("email", email)
    .maybeSingle();
  if (readError !== null) return fail("internal_error", dbErrorMessage(readError));
  if (known?.role === "admin") return fail("validation_failed", tr("That is your own address."));
  if (known?.role === "member" && known.closed_at === null) {
    return fail("validation_failed", tr("This person already has access."));
  }
  // Somebody whose access ended. The answer counts only for the account it was given about.
  const back = known?.role === "member" && answer.data?.id === known.id ? answer.data : null;
  if (known?.role === "member" && back === null) {
    return {
      ...fail(
        "validation_failed",
        tr("This address had access before. Say whether it is the same person."),
      ),
      former: { id: known.id, name: known.name ?? email, until: known.closed_at ?? "" },
    };
  }

  const account = await openAccount(email, known, back?.same === false ? "other" : "same");
  if (!account.ok) return fail("internal_error", tr("The auth server did not create the account."));
  const { error } = await supabase.rpc("person_admit", {
    p_profile_id: account.id,
    p_name: name.data,
  });
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  return { ok: true, id: account.id };
}

export type RemoveResult = { readonly ok: true; readonly tasks: number } | Failure;

/**
 * Ends a person's access. The database closes it first, so an open session reads nothing from that
 * moment; then the account is blocked. `tasksTo` is the agent row of whoever takes the open tasks.
 */
export async function removePerson(id: string, tasksTo: string | null): Promise<RemoveResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const person = uuidSchema.safeParse(id);
  const next = uuidSchema.nullable().safeParse(tasksTo);
  if (!person.success || !next.success) {
    return fail("validation_failed", tr("Invalid person."));
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("person_close", {
    p_profile_id: person.data,
    ...(next.data === null ? {} : { p_tasks_to: next.data }),
  });
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  if (!(await blockAccount(person.data))) {
    // The rules already answer nothing; this only stops a new sign-in, which the login refuses too.
    console.error("torrelume people: access ended, but the auth server did not block the account");
  }
  return { ok: true, tasks: data };
}

/** Gives access, or changes what was given: one grant per person or department and project. */
export async function saveGrant(input: GrantInput): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = grantSchema.safeParse(input);
  if (!parsed.success) return fail("validation_failed", tr("Invalid access."));
  const { personId, teamId, projectId, ...levels } = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.from("access_grants").upsert(
    {
      profile_id: personId,
      team_id: teamId,
      project_id: projectId,
      ...levels,
      preset: presetOf(levels),
    },
    { onConflict: "profile_id,team_id,project_id" },
  );
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  return { ok: true };
}

export async function deleteGrant(id: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid access."));
  const supabase = await createClient();
  const { error } = await supabase.from("access_grants").delete().eq("id", parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  return { ok: true };
}

/** Makes a department, or renames one. */
export async function saveTeam(id: string | null, name: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = z
    .object({ id: uuidSchema.nullable(), name: nameSchema.max(60) })
    .safeParse({ id, name });
  if (!parsed.success) {
    return fail("validation_failed", tr("Write a name, up to 60 characters."));
  }
  const supabase = await createClient();
  const { error } =
    parsed.data.id === null
      ? await supabase.from("teams").insert({ name: parsed.data.name })
      : await supabase.from("teams").update({ name: parsed.data.name }).eq("id", parsed.data.id);
  if (error?.code === UNIQUE_VIOLATION) {
    return fail("validation_failed", tr("There is already a department with this name."));
  }
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  return { ok: true };
}

/** Its people lose what they had through it, at once. */
export async function deleteTeam(id: string): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid department."));
  const supabase = await createClient();
  const { error } = await supabase.from("teams").delete().eq("id", parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  return { ok: true };
}

export async function setTeamMember(
  teamId: string,
  personId: string,
  member: boolean,
): Promise<ActionResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = z.object({ team_id: uuidSchema, profile_id: uuidSchema }).safeParse({
    team_id: teamId,
    profile_id: personId,
  });
  if (!parsed.success) return fail("validation_failed", tr("Invalid department."));
  const supabase = await createClient();
  const { error } = member
    ? await supabase.from("team_members").upsert(parsed.data, { ignoreDuplicates: true })
    : await supabase.from("team_members").delete().match(parsed.data);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  revalidatePath(PATH);
  return { ok: true };
}
