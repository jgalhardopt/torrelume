"use client";

/**
 * Keeps the Sala de controlo live over Realtime, the way Aprovações does: a
 * change to a table the blocks read asks the server for the page again (`router.refresh`), and
 * the server's rows are authoritative. One channel; no polling.
 *
 * The four tables are the ones in the `supabase_realtime` publication that move a block
 * (docs/01 §5): tasks (Para mim, Projetos, Atividade, HITL), approvals (Esperam por mim),
 * projects (names, archive, phase) and project_notes (a project's last activity). `task_events`
 * is not published; every event but a bare comment also writes its task row, so Atividade
 * follows the task changes. RLS applies to Realtime: only the admin session receives a row.
 *
 * A burst (an agent closing ten tasks) costs one refresh: the first change starts a short timer
 * and the ones that land before it fires ride along. Every join — the first one too — is
 * followed by one refresh: a write made between the server render and the join,
 * or while a dropped channel was down, is never delivered, so only a read picks it up.
 *
 * And a long burst is capped: a refresh re-renders the whole page (the layout, the
 * Sala's seven reads), so two refreshes are at least `MIN_REFRESH_INTERVAL_MS` apart. A minute of
 * agent writes used to cost about a hundred; now it costs about twenty, and the last change in a
 * burst is never dropped (the timer that is pending carries it).
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";

import { flags } from "@/lib/flags";
import { createClient } from "@/lib/supabase/client";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";

export const SALA_CHANNEL = "torrelume:sala";
export const SALA_TABLES = ["tasks", "approvals", "projects", "project_notes"] as const;

/** Long enough to fold a burst into one refresh, short enough to feel immediate. */
export const REFRESH_DELAY_MS = 600;

/** The least time between two refreshes, however long the burst runs. */
export const MIN_REFRESH_INTERVAL_MS = 3000;

export function SalaLive() {
  const router = useRouter();

  useEffect(() => {
    // The documented kill-switch: keep the server render and do not subscribe.
    if (!flags.realtime) return;

    const supabase = createClient();
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let channel: RealtimeChannel | undefined;
    let lastRefreshAt = Number.NEGATIVE_INFINITY;

    const schedule = (): void => {
      if (!active || timer !== undefined) return;
      const wait = Math.max(REFRESH_DELAY_MS, lastRefreshAt + MIN_REFRESH_INTERVAL_MS - Date.now());
      timer = setTimeout(() => {
        timer = undefined;
        if (!active) return;
        lastRefreshAt = Date.now();
        router.refresh();
      }, wait);
    };

    const subscribeNow = (): void => {
      if (!active) return;
      let next = supabase.channel(realtimeTopic(SALA_CHANNEL));
      for (const table of SALA_TABLES) {
        next = next.on("postgres_changes", { event: "*", schema: "public", table }, schedule);
      }
      channel = next.subscribe((status) => {
        if (!active || status !== "SUBSCRIBED") return;
        // supabase-js rejoins on its own after an error. Every join is followed by a catch-up
        // read: the server render was read before the channel listened, and a rejoin follows a
        // stretch with no events at all.
        schedule();
      });
    };

    // Join only after the socket carries the user's JWT (`realtime-auth.ts`).
    const pending = ensureRealtimeAuth(supabase);
    if (pending === null) subscribeNow();
    else void pending.then(subscribeNow);

    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      if (channel !== undefined) void supabase.removeChannel(channel);
    };
  }, [router]);

  return null;
}
