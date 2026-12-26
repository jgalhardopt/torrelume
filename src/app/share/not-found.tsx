import { tr } from "@/i18n/pages";
import type { Metadata } from "next";

import { ErrorState, PageContainer } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Invalid link"),
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Rendered (with a real 404) whenever `notFound()` fires under `/share`:
 * an unknown token, a malformed token, a revoked/expired link, or a task id
 * that is not in the link's scope. It never says which — an attacker scanning tokens learns
 * nothing — so the copy covers every case in one sentence.
 */
export default function ShareNotFound() {
  return (
    <PageContainer as="main" width="narrow" className="min-h-dvh justify-center">
      {/* The state is the whole page, so its title is the page's heading (h1). */}
      <ErrorState
        as="h1"
        title={tr("Invalid or disabled link")}
        description={tr(
          "This share link does not exist, was disabled or has expired. Check the address you received or ask the person who sent it for a new one.",
        )}
      />
    </PageContainer>
  );
}
