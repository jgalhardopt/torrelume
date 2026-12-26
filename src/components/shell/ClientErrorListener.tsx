"use client";

/**
 * Catches what React error boundaries do not: a thrown error outside render and a
 * rejected promise nobody handled. Mounted once in the root layout.
 */
import { useEffect } from "react";

import { reportClientError } from "@/lib/client-log";
import { STREAM_RETRY_KEY } from "./stream-recovery";

export function ClientErrorListener() {
  useEffect(() => {
    // Mounting means the app actually loaded; a stream-retry marker from an earlier
    // failure is spent, so a future "Connection closed." may retry again. `window.name` is the
    // fallback marker for browsers where `sessionStorage` throws.
    try {
      sessionStorage.removeItem(STREAM_RETRY_KEY);
    } catch {
      /* ignore */
    }
    if (window.name.includes(STREAM_RETRY_KEY)) {
      window.name = window.name.replaceAll(STREAM_RETRY_KEY, "").trim();
    }

    const onError = (event: ErrorEvent): void => {
      reportClientError(event.error ?? event.message, { event: "window.error" });
    };
    const onRejection = (event: PromiseRejectionEvent): void => {
      reportClientError(event.reason, { event: "unhandledrejection" });
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  return null;
}
