import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { adminEmailOrUndefined, hasPublicSupabaseEnv } from "@/lib/supabase/env";
import { getAdminUser } from "@/lib/supabase/session";

export const dynamic = "force-dynamic";

/**
 * The gate of the owner's pages: some of them read with the service key because they are behind it. The
 * proxy closes the same addresses, and the layout above draws the shell and says when nothing is set up.
 */
export default async function AdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  if (!hasPublicSupabaseEnv() || adminEmailOrUndefined() === undefined) return null;
  if ((await getAdminUser()) === null) redirect("/403");
  return children;
}
