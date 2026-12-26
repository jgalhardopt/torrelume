"use client";

import { tr } from "@/i18n/common";
import { useEffect } from "react";

import { useStreamRecovery } from "@/components/shell/stream-recovery";
import { BUTTON, Skeleton } from "@/components/ui";
import { ErrorState } from "@/components/ui";
import { reportClientError } from "@/lib/client-log";

/**
 * Root error boundary. Before this, an uncaught error in any loader/proxy-rendered
 * page replaced the whole app with the framework's bare 500. This renders a branded, retryable
 * surface instead. `reset()` re-renders the segment without a full reload.
 * The error is also reported to the structured server log.
 * A transient RSC stream failure ("Connection closed.", minified #412) reloads itself
 * once instead of asking the operator to refresh by hand; see `stream-recovery.ts`.
 */
export default function GlobalRouteError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  const retrying = useStreamRecovery(error);

  useEffect(() => {
    // The root boundary can only run in the browser; server errors are logged by `src/lib/log.ts`.
    console.error(error);
    reportClientError(error, { event: "route.error", route: window.location.pathname });
  }, [error]);

  if (retrying) {
    return (
      <div className="bg-bg flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-text text-xl font-semibold">
          {tr("The connection dropped while loading.")}
        </h1>
        <p className="text-text-muted max-w-md text-sm leading-relaxed">
          {tr("Reloading the page automatically…")}
        </p>
        <Skeleton className="max-w-xs" label={tr("Reconnecting")} />
      </div>
    );
  }

  return (
    <div className="bg-bg flex min-h-dvh flex-col items-center justify-center px-6">
      <ErrorState
        title={tr("Something failed.")}
        description={tr(
          "Try again. If it persists, check the Supabase status and the server logs.",
        )}
        action={
          <button type="button" onClick={reset} className={BUTTON}>
            {tr("Try again")}
          </button>
        }
      />
    </div>
  );
}
