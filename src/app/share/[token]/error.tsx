"use client";

/**
 * Error boundary for the guest share page. Keeps the pt-PT copy and the
 * noindex intent (next.config.ts also sets X-Robots-Tag on /share/*) even
 * when the server throws (e.g. missing env), instead of Next's bare fallback.
 */
import { tr } from "@/i18n/pages";
import { BUTTON, ErrorState } from "@/components/ui";

export default function ShareError({ reset }: { reset: () => void }) {
  return (
    <main className="text-text mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 text-center">
      <meta name="robots" content="noindex, nofollow" />
      <ErrorState
        as="h1"
        title={tr("List unavailable")}
        description={tr("A temporary error occurred. Try again shortly.")}
        action={
          <button type="button" onClick={reset} className={BUTTON}>
            {tr("Try again")}
          </button>
        }
      />
    </main>
  );
}
