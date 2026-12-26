"use client";

import { tr } from "@/i18n/common";
import { htmlSettings } from "@/i18n/config";
import { useEffect } from "react";

import { useStreamRecovery } from "@/components/shell/stream-recovery";
import { reportClientError } from "@/lib/client-log";

/**
 * `global-error.tsx` replaces the root layout when the error happens *in* the layout,
 * so it must render its own `<html>`/`<body>`. Inline styles only: the stylesheet may not have
 * loaded, which is exactly the class of failure this catches, so the colours below are literal
 * hex values on purpose (the design tokens are not available here).
 * The error is also reported to the structured server log.
 * A transient RSC stream failure ("Connection closed.", minified #412) reloads itself
 * once instead of asking the operator to refresh by hand; see `stream-recovery.ts`.
 */
export default function GlobalError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  const retrying = useStreamRecovery(error);

  useEffect(() => {
    console.error(error);
    reportClientError(error, { event: "global.error" });
  }, [error]);

  return (
    <html {...htmlSettings()}>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          background: "#000",
          color: "#e6e6e6",
          fontFamily: "system-ui, sans-serif",
          textAlign: "center",
          padding: "0 24px",
        }}
      >
        {retrying ? (
          <>
            <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>
              {tr("The connection dropped while loading.")}
            </h1>
            <p
              style={{ color: "#9aa0a6", maxWidth: 440, fontSize: 14, lineHeight: 1.6, margin: 0 }}
            >
              {tr("Reloading the page automatically…")}
            </p>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0, color: "#ff7a3d" }}>
              {tr("Something failed.")}
            </h1>
            <p
              style={{ color: "#9aa0a6", maxWidth: 440, fontSize: 14, lineHeight: 1.6, margin: 0 }}
            >
              {tr("Try again. If it persists, check the Supabase status and the server logs.")}
            </p>
            <button
              type="button"
              onClick={reset}
              style={{
                minHeight: 44,
                padding: "0 16px",
                background: "#111",
                color: "#e6e6e6",
                border: "1px solid #333",
                borderRadius: 8,
                fontFamily: "inherit",
                fontSize: 14,
                cursor: "pointer",
              }}
            >
              {tr("Try again")}
            </button>
          </>
        )}
      </body>
    </html>
  );
}
