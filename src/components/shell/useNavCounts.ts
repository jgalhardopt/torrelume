"use client";

/**
 * The bar's two figures, read in the browser after the page has painted.
 *
 *   Aprovações n  the pending approval requests: exactly what /approvals lists
 *                 (`listOpenApprovals`: every `approvals` row with `decision = 'pending'`, plus
 *                 Atlas's mail request waiting for the owner)
 *   Inbox n       unfiled tasks (the home page passes its own, live from the snapshot)
 *
 * Before this the figure beside "Aprovações" counted open HITL tasks, a different set from the
 * page it links to ("Aprovações 5" over a page of 3). The Sala's "Esperam por mim" stays the wider
 * set (requests plus blocked tasks that have not asked) and says so in its own words.
 *
 * The `(admin)` layout also awaited the counts before any page under it could paint, and kept
 * them for the whole visit (it persists across client navigations). Now one hook serves both
 * hosts: it reads after paint, again on every route change, and again when an approval or a task
 * changes over Realtime (folded and capped like the Sala's refresh). A failed read shows no figure.
 */
import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";
import { flags } from "@/lib/flags";
import { createClient } from "@/lib/supabase/client";
import { hasPublicSupabaseEnv } from "@/lib/supabase/env";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";

export const NAV_COUNTS_CHANNEL = "torrelume:nav-counts";

/** Dispatched on `window` after a write that moves a figure (an approval decided here). */
export const NAV_COUNTS_STALE_EVENT = "torrelume:nav-counts-stale";

/** Ask the bar to read its figures again now. */
export function markNavCountsStale(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(NAV_COUNTS_STALE_EVENT));
}

/** Fold a burst of changes into one read… */
export const NAV_COUNTS_DELAY_MS = 600;
/** …and never read more often than this, however long the burst. */
export const NAV_COUNTS_MIN_INTERVAL_MS = 3000;

export interface NavCounts {
  readonly approvals: number | null;
  readonly inbox: number | null;
}

export interface NavCountsWanted {
  /** The route: a new page reads the figures again (the layout around it does not re-render). */
  readonly pathname: string;
  readonly approvals: boolean;
  readonly inbox: boolean;
}

/**
 * /approvals' rows: every pending approval request, plus Atlas's mail request waiting for the owner
 * (`mail_grants`: listed on the same page, and until torrelume's own bot (part d) this figure
 * is how the owner sees one inside its 15 minutes). Head counts, no rows. A failed mail read only drops
 * the mail part: the approvals figure still shows.
 */
async function readApprovalsCount(supabase: SupabaseClient<Database>): Promise<number | null> {
  try {
    const [approvals, mail] = await Promise.all([
      supabase
        .from("approvals")
        .select("id", { count: "exact", head: true })
        .eq("decision", "pending"),
      readMailRequestsCount(supabase),
    ]);
    return approvals.error === null ? (approvals.count ?? 0) + mail : null;
  } catch {
    return null;
  }
}

async function readMailRequestsCount(supabase: SupabaseClient<Database>): Promise<number> {
  try {
    const { count, error } = await supabase
      .from("mail_grants")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending")
      .gt("pending_until", new Date().toISOString());
    return error === null ? (count ?? 0) : 0;
  } catch {
    return 0;
  }
}

/** Unfiled tasks, the drawer's rule: not deleted, not archived, no project. A head count. */
async function readInboxCount(supabase: SupabaseClient<Database>): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from("tasks")
      .select("id", { count: "exact", head: true })
      .is("deleted_at", null)
      .is("archived_at", null)
      .is("project_id", null);
    return error === null ? (count ?? 0) : null;
  } catch {
    return null;
  }
}

const UNKNOWN: NavCounts = { approvals: null, inbox: null };

export function useNavCounts({ pathname, approvals, inbox }: NavCountsWanted): NavCounts {
  const [counts, setCounts] = useState<NavCounts>(UNKNOWN);
  const enabled = (approvals || inbox) && hasPublicSupabaseEnv();
  // The latest read wins; one that started earlier and lands later is dropped.
  const generation = useRef(0);
  const readRef = useRef<() => void>(() => undefined);

  // After paint, and on every route change. The read is kept for the Realtime effect below.
  useEffect(() => {
    if (!enabled) return;
    let supabase: SupabaseClient<Database>;
    try {
      supabase = createClient();
    } catch {
      return;
    }
    let active = true;
    const read = (): void => {
      const mine = ++generation.current;
      void Promise.all([
        approvals ? readApprovalsCount(supabase) : Promise.resolve(null),
        inbox ? readInboxCount(supabase) : Promise.resolve(null),
      ]).then(([approvalsCount, inboxCount]) => {
        if (active && mine === generation.current) {
          setCounts({ approvals: approvalsCount, inbox: inboxCount });
        }
      });
    };
    readRef.current = read;
    read();
    return () => {
      active = false;
      readRef.current = () => undefined;
    };
  }, [enabled, approvals, inbox, pathname]);

  // Live: a change to a task or an approval reads again, folded and capped.
  useEffect(() => {
    if (!enabled || !flags.realtime) return;
    let supabase: SupabaseClient<Database>;
    try {
      supabase = createClient();
    } catch {
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastReadAt = Number.NEGATIVE_INFINITY;
    let channel: RealtimeChannel | undefined;

    const schedule = (): void => {
      if (!active || timer !== undefined) return;
      const wait = Math.max(
        NAV_COUNTS_DELAY_MS,
        lastReadAt + NAV_COUNTS_MIN_INTERVAL_MS - Date.now(),
      );
      timer = setTimeout(() => {
        timer = undefined;
        if (!active) return;
        lastReadAt = Date.now();
        readRef.current();
      }, wait);
    };

    const subscribeNow = (): void => {
      if (!active) return;
      // A topic per mount: the bar moves between hosts (home ↔ an `(admin)` page) and
      // a fixed topic could hand the new mount the old, leaving channel.
      channel = supabase
        .channel(realtimeTopic(NAV_COUNTS_CHANNEL))
        .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, schedule)
        .on("postgres_changes", { event: "*", schema: "public", table: "approvals" }, schedule)
        // Every join reads again: changes while the socket was down were never delivered.
        .subscribe((status) => {
          if (status === "SUBSCRIBED") schedule();
        });
    };
    const pending = ensureRealtimeAuth(supabase);
    if (pending === null) subscribeNow();
    else void pending.then(subscribeNow);

    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      if (channel !== undefined) void supabase.removeChannel(channel);
    };
  }, [enabled]);

  // A decision taken on this page (Aprovações) says so, and the figure is read again at
  // once, Realtime or not (the kill-switch, a channel still joining).
  useEffect(() => {
    if (!enabled) return;
    const stale = (): void => readRef.current();
    window.addEventListener(NAV_COUNTS_STALE_EVENT, stale);
    return () => window.removeEventListener(NAV_COUNTS_STALE_EVENT, stale);
  }, [enabled]);

  return enabled ? counts : UNKNOWN;
}
