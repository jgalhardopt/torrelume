import type { Metadata } from "next";

import { ManualView } from "@/components/manual/ManualView";
import { loadManual, manualSite, MANUAL_UPDATED_AT } from "@/lib/manual";

export const metadata: Metadata = {
  title: "Manual",
  robots: { index: false, follow: false },
};

/**
 * The full manual, printable. `(admin)/layout.tsx` has already checked the admin session, so the
 * page only loads the text in the instance's language. `dynamic` like the rest of the group.
 */
export const dynamic = "force-dynamic";

export default async function ManualPage() {
  return (
    <ManualView manual={await loadManual()} site={manualSite()} updatedAt={MANUAL_UPDATED_AT} />
  );
}
