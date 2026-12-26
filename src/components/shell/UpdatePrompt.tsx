"use client";

/**
 * "Há uma versão nova do torrelume." — after a rebuild on the server an open tab (or the installed PWA)
 * keeps running the old bundle. While the tab is visible it asks `/api/version` every minute,
 * and on focus / online / becoming visible; when the server's build id differs from the one baked
 * into this bundle it shows a calm banner. It never reloads by itself: the owner may be typing.
 * A chunk that fails to load after a deploy raises the same banner instead of a broken screen.
 * Off when the build id is unknown (local dev, any build without `BUILD_ID`).
 */
import { tr } from "@/i18n/common";
import { useCallback, useEffect, useRef, useState } from "react";

import { BUILD_ID, isChunkLoadError, isNewerBuild } from "@/lib/build-id";

export const VERSION_POLL_MS = 60_000;
export const SNOOZE_MS = 30 * 60_000;

export type UpdatePromptProps = {
  /** Test seam: defaults to the id baked into the bundle. */
  readonly clientBuild?: string;
  readonly fetchBuild?: () => Promise<unknown>;
  readonly onReload?: () => void;
};

async function fetchServerBuild(): Promise<unknown> {
  const response = await fetch("/api/version", { cache: "no-store" });
  if (!response.ok) return null;
  const body: unknown = await response.json();
  return typeof body === "object" && body !== null && "build" in body ? body.build : null;
}

export function UpdatePrompt({
  clientBuild = BUILD_ID,
  fetchBuild = fetchServerBuild,
  onReload = () => window.location.reload(),
}: UpdatePromptProps) {
  const [available, setAvailable] = useState(false);
  const snoozedUntil = useRef(0);
  const [snoozed, setSnoozed] = useState(false);
  const snoozeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const enabled = clientBuild !== "";

  const check = useCallback(async () => {
    try {
      if (isNewerBuild(clientBuild, await fetchBuild())) setAvailable(true);
    } catch {
      // Offline or the server is restarting: try again on the next tick.
    }
  }, [clientBuild, fetchBuild]);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = (): void => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const start = (): void => {
      stop();
      timer = setInterval(() => void check(), VERSION_POLL_MS);
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") {
        void check();
        start();
      } else {
        stop();
      }
    };
    const onWake = (): void => {
      if (document.visibilityState === "visible") void check();
    };
    const onFailure = (reason: unknown): void => {
      if (!isChunkLoadError(reason)) return;
      // A broken screen beats a snooze: the chunk is gone, only a reload helps.
      snoozedUntil.current = 0;
      setSnoozed(false);
      setAvailable(true);
    };
    const onError = (event: ErrorEvent): void => onFailure(event.error ?? event.message);
    const onRejection = (event: PromiseRejectionEvent): void => onFailure(event.reason);

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [enabled, check]);

  useEffect(() => () => clearTimeout(snoozeTimer.current), []);

  const snooze = (): void => {
    snoozedUntil.current = Date.now() + SNOOZE_MS;
    setSnoozed(true);
    clearTimeout(snoozeTimer.current);
    snoozeTimer.current = setTimeout(() => setSnoozed(false), SNOOZE_MS);
  };

  if (!enabled || !available || snoozed) return null;

  return (
    <div className="torrelume-update" data-testid="update-prompt" role="status">
      <div className="torrelume-update__card glass border border-teal text-teal">
        <span className="font-mono text-xs">{tr("There is a new version of {app}.")}</span>
        <button
          type="button"
          className="torrelume-update__action font-mono text-[11px] font-semibold tracking-wide uppercase underline-offset-2 hover:underline"
          onClick={onReload}
        >
          {tr("Update")}
        </button>
        <button
          type="button"
          className="torrelume-update__later font-mono text-[11px] tracking-wide uppercase underline-offset-2 hover:underline"
          onClick={snooze}
        >
          {tr("Later")}
        </button>
      </div>
    </div>
  );
}
