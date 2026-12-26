"use client";

import { tr } from "@/i18n/common";
import { useEffect } from "react";

import { BUTTON, ErrorState } from "@/components/ui";

/**
 * Error boundary for the `(auth)` route group (`/login`).
 *
 * A suspended PWA webview can submit a page from an older deploy, whose server-action reference
 * no longer exists on the server; that crash previously landed the owner on the generic
 * "Application error" page with no way out. This panel explains and reloads — a full reload
 * always fetches the current login page.
 */
export default function AuthRouteError({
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
    <ErrorState
      title={tr("Page out of date.")}
      description={tr(
        "The previous step failed, usually because the installed app kept an old version of this page. Reload; if it happens again, close the app completely (App Switcher) and reopen it.",
      )}
      action={
        <button
          type="button"
          onClick={() => {
            reset();
            window.location.reload();
          }}
          className={BUTTON}
        >
          {tr("Reload")}
        </button>
      }
    />
  );
}
