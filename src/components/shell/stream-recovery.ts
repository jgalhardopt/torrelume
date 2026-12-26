"use client";

/**
 * Recovery from a transient RSC stream failure.
 *
 * React reports `Error("Connection closed.")` (minified #412) when the server's streamed payload
 * ends before the root finished — a flaky network or a CDN cutting a long response, not a bug in
 * the page. The payload is gone with the stream, so the only recovery is a reload; this hook does
 * it once, automatically, instead of leaving the operator staring at an error screen.
 *
 * Loop guard: the attempt is recorded in `sessionStorage` before the reload, and
 * `ClientErrorListener` clears it whenever the app actually mounts. A second consecutive failure
 * therefore shows the real error instead of reloading forever.
 */
import { useEffect, useState } from "react";

export const STREAM_RETRY_KEY = "torrelume:stream-retry";

/** Dev builds keep the plain message; production rewrites it ("Minified React error #412; visit …"). */
const TRANSIENT_MESSAGES = ["Connection closed.", "Minified React error #412"];

export function isTransientStreamError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("message" in error)) return false;
  const message = String(error.message);
  return TRANSIENT_MESSAGES.some(
    (transient) => message === transient || message.startsWith(`${transient};`),
  );
}

/**
 * `true` while a one-shot retry is scheduled (the caller shows a "reconnecting" state instead of
 * the error), `false` otherwise. Never reloads twice per tab session.
 */
export function useStreamRecovery(error: Error & { readonly digest?: string }): boolean {
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!isTransientStreamError(error)) return;

    try {
      if (sessionStorage.getItem(STREAM_RETRY_KEY) !== null) return;
      sessionStorage.setItem(STREAM_RETRY_KEY, "1");
    } catch {
      // `sessionStorage` can throw in hardened private-mode browsers. `window.name` survives the
      // reload inside the same tab, so it becomes the per-tab loop guard instead.
      if (window.name.includes(STREAM_RETRY_KEY)) return;
      window.name = `${window.name} ${STREAM_RETRY_KEY}`;
    }

    setRetrying(true); // eslint-disable-line react-hooks/set-state-in-effect -- one-shot: the boundary must paint "reconnecting" once before the reload fires
    // A beat lets the boundary paint the reconnecting state before the reload.
    const timer = window.setTimeout(() => window.location.reload(), 500);
    return () => window.clearTimeout(timer);
  }, [error]);

  return retrying;
}
