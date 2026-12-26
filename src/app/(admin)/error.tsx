"use client";

import { tr } from "@/i18n/common";
import { useEffect } from "react";

import { BUTTON, ErrorState } from "@/components/ui";

/**
 * Error boundary for the `(admin)` route group (`/settings`). Renders inside the admin
 * layout's `<main>`, so it does not draw its own full-screen shell or top bar.
 */
export default function AdminRouteError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <ErrorState
        title={tr("Could not load this page.")}
        description={tr("Try again. If it persists, check the server logs.")}
        action={
          <button type="button" onClick={reset} className={BUTTON}>
            {tr("Try again")}
          </button>
        }
      />
    </div>
  );
}
