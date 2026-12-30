import "server-only";

/**
 * Who may ask for a sign-in code (ADR-0015, ADR-0032 D9): the owner, and the people the owner let in
 * whose access has not ended. Called before there is a session, so it reads with the service role;
 * the answer never reaches the browser (`login/actions.ts` says the same either way).
 *
 * Everybody's address goes through the same query, the owner's too, so the time tells nothing. When it
 * fails, the owner can still get in and nobody else.
 */
import { createServiceClient } from "@/lib/supabase/service";
import { isAdminEmail } from "@/lib/supabase/routing";

async function isMember(email: string): Promise<boolean> {
  try {
    const { data, error } = await createServiceClient()
      .from("profiles")
      .select("id")
      .eq("email", email)
      .eq("role", "member")
      .is("closed_at", null)
      .maybeSingle();
    if (error !== null) {
      console.error(
        `torrelume auth: could not look up who may sign in — ${error.code ?? "no code"}`,
      );
      return false;
    }
    return data !== null;
  } catch (error) {
    console.error(
      `torrelume auth: could not look up who may sign in — ${error instanceof Error ? error.message : "unknown error"}`,
    );
    return false;
  }
}

/** `email` as `normalizeEmail` returns it: trimmed, lower case. */
export async function maySignIn(email: string, admin: string): Promise<boolean> {
  const member = await isMember(email);
  return isAdminEmail(email, admin) || member;
}
