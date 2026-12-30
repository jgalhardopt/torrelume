import "server-only";

/**
 * A person's account at the auth server (ADR-0032 D9, D10). It needs the service role, because
 * sign-up is closed. The caller has checked that the owner asks. No account has a password.
 */
import { randomBytes } from "node:crypto";

import { createServiceClient } from "@/lib/supabase/service";
import { releasedAddress } from "./released";

export type Account = { readonly ok: true; readonly id: string } | { readonly ok: false };

/** Long enough to mean "until the owner lets them in again". */
const BLOCKED = "876000h";

/**
 * An account that only this person can use. `known` is the profile the address already has:
 *
 *  - none: a new account, its address confirmed, so nobody else can claim it;
 *  - `viewer`: somebody registered the address while sign-up was open. They may know its password or
 *    still have a session, so it is replaced. A viewer owns nothing.
 *  - `member` whose access ended, and it is the same person: the same account, with whatever password it
 *    might have replaced.
 *  - `member` whose access ended, and the address is somebody else's now (`who` is `"other"`): the old
 *    account gives the address up and stays blocked, with its name on what it wrote, and the address gets
 *    a new account. Not to be undone. When the second step fails, the address is free and the next try
 *    finds no profile.
 */
export async function openAccount(
  email: string,
  known: { readonly id: string; readonly role: string } | null,
  who: "same" | "other" = "same",
): Promise<Account> {
  const { admin } = createServiceClient().auth;
  if (known?.role === "member" && who === "other") {
    const { error } = await admin.updateUserById(known.id, {
      email: releasedAddress(known.id),
      email_confirm: true,
      ban_duration: BLOCKED,
      password: randomBytes(32).toString("hex"),
    });
    if (error !== null) return refused("release the address of", error);
  } else if (known?.role === "member") {
    const { error } = await admin.updateUserById(known.id, {
      ban_duration: "none",
      email_confirm: true,
      password: randomBytes(32).toString("hex"),
    });
    return error === null ? { ok: true, id: known.id } : refused("reopen", error);
  }
  if (known !== null && known.role !== "member") {
    if (known.role !== "viewer") return { ok: false };
    const { error } = await admin.deleteUser(known.id);
    if (error !== null) return refused("replace", error);
  }
  const { data, error } = await admin.createUser({ email, email_confirm: true });
  return error === null && data.user !== null
    ? { ok: true, id: data.user.id }
    : refused("create", error);
}

/** No new session and no refresh for this account. */
export async function blockAccount(id: string): Promise<boolean> {
  const { error } = await createServiceClient().auth.admin.updateUserById(id, {
    ban_duration: BLOCKED,
  });
  if (error !== null) refused("block", error);
  return error === null;
}

function refused(
  step: string,
  error: { code?: string | undefined; message: string } | null,
): Account {
  console.error(`torrelume people: could not ${step} the account — ${error?.code ?? "no user"}`);
  return { ok: false };
}
