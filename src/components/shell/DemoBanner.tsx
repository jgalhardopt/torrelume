"use client";

/**
 * The line over a demo build: what this is, when it resets, and where to get the real thing.
 *
 * It also speaks for everything the demo refuses. A refused call leaves a short-lived cookie
 * (`refused-cookie.ts`) or raises an event (`announce.ts`); many screens only say "could not save",
 * so the reason appears here as a toast, unless the screen has already given it.
 */
import { useEffect, useId, useState } from "react";

import { tr } from "@/i18n/common";
import { DEMO_REFUSAL_EVENT } from "@/lib/demo/announce";
import { DEMO_OWNER_NAME, REFUSED_COOKIE } from "@/lib/demo/constants";
import { DEMO_REPO_URL, DEMO_SELF_HOST_URL } from "@/lib/demo/links";
import { demoRefusalMessage } from "@/lib/demo/refusal";
import {
  DEMO_PEOPLE,
  DEMO_PERSON_NAMES,
  isDemoPerson,
  SEE_AS_PATH,
  type DemoPersonKey,
} from "@/lib/demo/see-as";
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

/** What each of the four was given, in a few words (`src/lib/demo/seed/team.ts`). */
const WHAT_THEY_HAVE: Readonly<Record<DemoPersonKey, () => string>> = {
  tamsin: () => tr("leads one project"),
  noor: () => tr("works on two projects"),
  idris: () => tr("keeps the accounts, sees Money"),
  maeve: () => tr("reads one project"),
};
const OWNER = "owner";

/**
 * "See as": the app as one of the four invented colleagues gets it. The choice goes to the server,
 * which answers every question from then on with that person's rights, and the page starts again
 * from the canvas, the one place everybody has.
 */
function SeeAs({ current }: { readonly current: DemoPersonKey | null }) {
  const id = useId();
  const [busy, setBusy] = useState(false);

  async function choose(value: string): Promise<void> {
    setBusy(true);
    try {
      await fetch(SEE_AS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ person: isDemoPerson(value) ? value : null }),
      });
    } finally {
      // A whole new page: every layout has to ask again who is looking.
      window.location.replace("/");
    }
  }

  return (
    <span className="flex min-w-0 shrink items-center gap-1.5">
      <label htmlFor={id} className="hidden shrink-0 sm:inline">
        {tr("See as")}
      </label>
      <select
        id={id}
        aria-label={tr("See as")}
        className={
          "demo-see-as border-border text-text focus-visible:ring-teal min-w-0 rounded-sm border bg-transparent outline-none focus-visible:ring-2"
        }
        data-testid="demo-see-as"
        value={current ?? OWNER}
        disabled={busy}
        onChange={(event) => void choose(event.target.value)}
      >
        <option
          value={OWNER}
        >{`${DEMO_OWNER_NAME}: ${tr("runs the studio, sees everything")}`}</option>
        {DEMO_PEOPLE.map((key) => (
          <option key={key} value={key}>
            {`${DEMO_PERSON_NAMES[key]}: ${WHAT_THEY_HAVE[key]()}`}
          </option>
        ))}
      </select>
    </span>
  );
}

export function DemoBanner({ seeAs = null }: { readonly seeAs?: DemoPersonKey | null }) {
  return (
    <>
      <aside
        aria-label={tr("About this demo")}
        className="demo-banner bg-surface text-text-muted border-border border-b text-xs"
      >
        <span className="shrink-0 sm:hidden">{tr("Demo")}</span>
        <span className="hidden min-w-0 truncate lg:inline">
          {tr("Demo: invented data, resets when you leave")}
        </span>
        <span className="hidden min-w-0 truncate sm:inline lg:hidden">
          {tr("Demo: invented data")}
        </span>
        <SeeAs current={seeAs} />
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
