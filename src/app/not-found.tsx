import { tr } from "@/i18n/common";
import type { Metadata } from "next";
import Link from "next/link";

import { BUTTON_PRIMARY, EmptyState } from "@/components/ui";

export const metadata: Metadata = {
  title: tr("Page not found"),
  robots: { index: false, follow: false },
};

/** An address that leads nowhere. Outside the app's bar, so it brings its own way back. */
export default function NotFound() {
  return (
    <main className="bg-bg flex min-h-dvh flex-col items-center justify-center px-6">
      <EmptyState
        as="h1"
        title={tr("Page not found")}
        description={tr("The address has a typo, or what it opened is no longer here.")}
        action={
          <Link href="/sala" className={BUTTON_PRIMARY}>
            {tr("Back to the control room")}
          </Link>
        }
      />
    </main>
  );
}
