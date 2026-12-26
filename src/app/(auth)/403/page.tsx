import { tr } from "@/i18n/common";
import type { Metadata } from "next";

import { BUTTON } from "@/components/ui";
import { getSessionUser, isAdminEmail } from "@/lib/supabase/session";

export const metadata: Metadata = {
  title: tr("No access"),
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** The admin's own address without the admin role: setup did not run, or did not finish. */
async function isUnfinishedSetup(): Promise<boolean> {
  try {
    const user = await getSessionUser();
    return user !== null && isAdminEmail(user.email);
  } catch {
    return false;
  }
}

/**
 * Shown to a user with a valid Supabase session who is not the admin.
 * The only way out is to sign out, so the form posts straight to /logout.
 */
export default async function ForbiddenPage() {
  const unfinished = await isUnfinishedSetup();
  return (
    <>
      <h1 className="text-text text-2xl font-semibold">{tr("No access")}</h1>
      <p className="text-text-muted mt-3 text-sm leading-relaxed">
        {unfinished
          ? tr(
              "This is the admin's address, but the account does not have the admin role yet. Run npm run setup on the server (it is safe to run again), then sign in again.",
            )
          : tr(
              "This session does not have admin permissions. If you need access, ask for a share link.",
            )}
      </p>
      <form action="/logout" method="post" className="mt-8">
        <button type="submit" className={`${BUTTON} w-full`}>
          {tr("Sign out")}
        </button>
      </form>
    </>
  );
}
