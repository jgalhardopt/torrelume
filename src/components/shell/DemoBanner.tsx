"use client";

/**
 * The line over a demo build: what this is, when it resets, and where to get the real thing.
 *
 * It also speaks for everything the demo refuses. A refused call leaves a short-lived cookie
 * (`refused-cookie.ts`) or raises an event (`announce.ts`); many screens only say "could not save",
 * so the reason appears here as a toast, unless the screen has already given it.
 */
import { useEffect } from "react";

import { tr } from "@/i18n/common";
import { DEMO_REFUSAL_EVENT } from "@/lib/demo/announce";
import { REFUSED_COOKIE } from "@/lib/demo/constants";
import { DEMO_REPO_URL, DEMO_SELF_HOST_URL } from "@/lib/demo/links";
import { demoRefusalMessage } from "@/lib/demo/refusal";
import "./demo-banner.css";
import { ToastProvider, useToast } from "./Toaster";

/** Time for the screen that asked to show its own message first. */
const SETTLE_MS = 200;
const LINK =
  "text-teal rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-teal";

/** True once per refusal: reads the server's mark and removes it. */
function takeRefusedMark(): boolean {
  if (!document.cookie.split("; ").some((pair) => pair.startsWith(`${REFUSED_COOKIE}=`)))
    return false;
  document.cookie = `${REFUSED_COOKIE}=; path=/; max-age=0`;
  return true;
}

function RefusalToasts() {
  const toast = useToast();
  useEffect(() => {
    const message = demoRefusalMessage();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const announce = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const shown = [...document.querySelectorAll('[role="alert"], [data-testid="toast"]')];
        if (!shown.some((node) => node.textContent?.includes(message))) toast.error(message);
      }, SETTLE_MS);
    };

    // Server Actions, route calls and supabase-js all go through `fetch`.
    const original = window.fetch;
    const watched: typeof fetch = async (...args) => {
      const response = await original(...args);
      if (takeRefusedMark()) announce();
      return response;
    };
    window.fetch = watched;
    window.addEventListener(DEMO_REFUSAL_EVENT, announce);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(DEMO_REFUSAL_EVENT, announce);
      if (window.fetch === watched) window.fetch = original;
    };
  }, [toast]);
  return null;
}

export function DemoBanner() {
  return (
    <>
      <aside
        aria-label={tr("About this demo")}
        className="demo-banner bg-surface text-text-muted border-border border-b text-xs"
      >
        <span className="min-w-0 truncate sm:hidden">{tr("Demo: invented data")}</span>
        <span className="hidden min-w-0 truncate sm:inline">
          {tr("Demo: invented data, resets after 30 minutes")}
        </span>
        <span className="flex shrink-0 gap-3">
          <a className={LINK} href={DEMO_REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a className={LINK} href={DEMO_SELF_HOST_URL} target="_blank" rel="noreferrer">
            {tr("Self-host it")}
          </a>
        </span>
      </aside>
      <ToastProvider>
        <RefusalToasts />
      </ToastProvider>
    </>
  );
}
