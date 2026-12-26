"use client";

/**
 * Keep a server-rendered `GraphSnapshot` live.
 *
 * One Realtime channel carries `tasks`, `projects`, `project_edges`, `tags` / `project_tags`
 *, `boards` / `board_projects` and `regions` — the tables in the
 * `supabase_realtime` publication that the canvas cares about (docs/01 §5, publication
 * migrations `20260916000019`, `20260916000021` and `20260916000023`). RLS applies to Realtime,
 * so only the admin session ever receives a row.
 *
 * The snapshot is patched locally by `applyChange`, which recomputes `project_stats` for the
 * touched project only — no refetch, so a change is on screen within one tick of delivery.
 *
 * `initial` must be a stable reference: the hook treats a *new identity* as "the server sent
 * fresh rows" and rebuilds from it, so a caller that builds the snapshot inline on every render
 * would reset (and re-render) forever. Pass the object a Server Component handed down.
 *
 * Catch-up. Realtime only delivers what commits after the channel has joined,
 * so a write made between the server render and the join (≈ 300 ms after hydration, longer on a
 * slow phone), or while the socket was down, would stay missing until a reload while the dot
 * says "live". Every SUBSCRIBED (the first join and every re-join) therefore asks the server for
 * a fresh snapshot (`router.refresh()`, at most once per `CATCH_UP_MIN_INTERVAL_MS`).
 *
 * A server read is the truth. A delivered change is applied at once
 * and kept only to bridge the reads that were already in flight when it arrived (one of
 * them landing later must not take the row back). Each delivery carries a mark
 * (`realtime-mark.ts`), and every snapshot the mark its request was sent with, so a new snapshot:
 *   - lets go of every change marked at or below its own mark (it was asked for after them, so
 *     it holds them, or something newer), and re-applies the rest on top, in delivery order;
 *   - re-applies nothing while the channel is not "live" (a dropped socket may have missed a
 *     delete or a newer version, so the read stands alone and the kept changes go);
 *   - re-applies once and lets go when it carries no mark (nothing to compare with);
 *   - is set aside when it was read before the one on screen (`readAt`: a back/forward restore
 *     of a cached page, a read that lost a race).
 * Kept changes are also capped in number and in age. Nothing depends on the order in which Next
 * runs router actions, and nothing compares `updated_at` stamps.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { applyChange, rebaseChanges, toGraphChange } from "@/lib/data/reduce";
import type { GraphChange, RealtimeChangePayload } from "@/lib/data/reduce";
import type { GraphSnapshot } from "@/lib/data/types";
import { createClient } from "@/lib/supabase/client";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { markDelivery } from "@/lib/supabase/realtime-mark";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";
import { flags } from "@/lib/flags";

export type LiveStatus = "connecting" | "live" | "reconnecting" | "error" | "off";

export type LiveGraph = {
  readonly snapshot: GraphSnapshot;
  readonly status: LiveStatus;
  /** `Date.now()` of the last applied change, or `null` while nothing has arrived. */
  readonly lastEventAt: number | null;
};

const CHANNEL_NAME = "torrelume:graph";

/** At most one catch-up read per this interval, however often the channel re-joins. */
export const CATCH_UP_MIN_INTERVAL_MS = 3_000;
/** At most this many kept changes (the oldest go first); a read in flight bridges a few. */
export const MAX_KEPT_CHANGES = 200;
/** A kept change older than this is let go: no read stays in flight that long. */
export const MAX_KEPT_AGE_MS = 30_000;

/**
 * A delivered change, its delivery mark (`null` when the browser could not keep the cookie) and
 * when it arrived (`Date.now()`).
 */
type KeptChange = {
  readonly change: GraphChange;
  readonly mark: number | null;
  readonly at: number;
};

/** The kept changes still young enough to bridge a read, at most `MAX_KEPT_CHANGES`. */
const bounded = (kept: readonly KeptChange[], now: number): readonly KeptChange[] => {
  const young = kept.filter((entry) => now - entry.at <= MAX_KEPT_AGE_MS);
  return young.length <= MAX_KEPT_CHANGES ? young : young.slice(-MAX_KEPT_CHANGES);
};

/** Whether `next` was read before the snapshot adopted last (both stamped by the server). */
const readEarlier = (next: GraphSnapshot, adoptedReadAt: number | undefined): boolean =>
  next.readAt !== undefined && adoptedReadAt !== undefined && next.readAt < adoptedReadAt;

export function useLiveGraph(initial: GraphSnapshot): LiveGraph {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<GraphSnapshot>(initial);
  // The kill-switch decides the starting status; no setState-in-effect needed.
  const [status, setStatus] = useState<LiveStatus>(flags.realtime ? "connecting" : "off");
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  // The delivered changes a read in flight may still lack, in delivery order.
  const [kept, setKept] = useState<readonly KeptChange[]>([]);
  // The server's `readAt` of the snapshot under the one on screen.
  const [adoptedReadAt, setAdoptedReadAt] = useState<number | undefined>(initial.readAt);

  // A new `initial` identity means the server re-rendered (router.refresh — our catch-up or an
  // action's —, navigation, revalidate, a back/forward restore). This is React's "adjusting state
  // when a prop changes" pattern: it re-renders before the DOM is touched, which beats an effect
  // (no flash of the stale snapshot).
  const [renderedInitial, setRenderedInitial] = useState<GraphSnapshot>(initial);
  if (renderedInitial !== initial) {
    setRenderedInitial(initial);
    // An older read than the one on screen changes nothing (its rows are older).
    if (!readEarlier(initial, adoptedReadAt)) {
      setAdoptedReadAt(initial.readAt ?? adoptedReadAt);
      const mark = initial.liveMark ?? null;
      // A change marked after this read's mark arrived after the request left (with no
      // mark on the read, the request left before any mark was written): this read may lack it.
      const after = (entry: KeptChange): boolean =>
        entry.mark !== null && (mark === null || entry.mark > mark);
      // eslint-disable-next-line react-hooks/purity -- the age cap reads the clock once per new snapshot; any instant of this render will do
      const young = status === "live" ? bounded(kept, Date.now()) : [];
      // A change with no mark cannot be compared: it is put back on this read and let go.
      const open = young.filter((entry) => entry.mark === null || after(entry));
      setSnapshot(
        open.length === 0
          ? initial
          : rebaseChanges(
              initial,
              open.map((entry) => entry.change),
            ),
      );
      setKept(open.filter(after));
    }
  }

  // The router is stable, but read through a ref so the subscription effect runs once.
  const refreshRef = useRef(router.refresh);
  useEffect(() => {
    refreshRef.current = router.refresh;
  }, [router]);

  useEffect(() => {
    // `NEXT_PUBLIC_FLAG_REALTIME=0` is the documented kill-switch: keep the
    // server-rendered snapshot and say so, instead of subscribing and never updating.
    if (!flags.realtime) return;

    const supabase = createClient();
    let active = true;

    const handle = (payload: RealtimeChangePayload): void => {
      if (!active) return;
      const change = toGraphChange(payload);
      if (change === null) return;
      const now = Date.now();
      const entry: KeptChange = { change, mark: markDelivery(), at: now };
      setSnapshot((previous) => applyChange(previous, change));
      setKept((previous) => bounded([...previous, entry], now));
      setLastEventAt(now);
    };

    // One catch-up read per join, never more often than the interval: a flapping socket gets a
    // trailing read instead of one per flap.
    let lastCatchUpAt = Number.NEGATIVE_INFINITY;
    let catchUpTimer: ReturnType<typeof setTimeout> | undefined;
    const catchUp = (): void => {
      if (!active) return;
      lastCatchUpAt = Date.now();
      catchUpTimer = undefined;
      refreshRef.current();
    };
    const scheduleCatchUp = (): void => {
      if (catchUpTimer !== undefined) return;
      const wait = lastCatchUpAt + CATCH_UP_MIN_INTERVAL_MS - Date.now();
      if (wait <= 0) catchUp();
      else catchUpTimer = setTimeout(catchUp, wait);
    };

    let channel: RealtimeChannel | undefined;
    const subscribeNow = (): void => {
      if (!active) return;
      channel = supabase
        .channel(realtimeTopic(CHANNEL_NAME))
        .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, handle)
        .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, handle)
        .on("postgres_changes", { event: "*", schema: "public", table: "project_edges" }, handle)
        // A tag node is moved, renamed, recoloured or (un)assigned from anywhere.
        .on("postgres_changes", { event: "*", schema: "public", table: "tags" }, handle)
        .on("postgres_changes", { event: "*", schema: "public", table: "project_tags" }, handle)
        // A board title card is moved, renamed, recoloured, re-imaged or re-grouped.
        .on("postgres_changes", { event: "*", schema: "public", table: "boards" }, handle)
        .on("postgres_changes", { event: "*", schema: "public", table: "board_projects" }, handle)
        // A background region is drawn, moved, resized, recoloured or removed elsewhere.
        .on("postgres_changes", { event: "*", schema: "public", table: "regions" }, handle)
        .subscribe((subscriptionStatus) => {
          if (!active) return;
          switch (subscriptionStatus) {
            case "SUBSCRIBED":
              setStatus("live");
              scheduleCatchUp();
              return;
            // supabase-js retries both of these on its own (exponential back-off, then a fresh
            // join); we only report it, never tear the channel down, or we would lose the retry.
            case "CHANNEL_ERROR":
              setStatus("error");
              return;
            case "TIMED_OUT":
            case "CLOSED":
              setStatus("reconnecting");
              return;
            default:
              return;
          }
        });
    };

    // Join only after the socket carries the user's JWT (see realtime-auth.ts).
    const pending = ensureRealtimeAuth(supabase);
    if (pending === null) subscribeNow();
    else void pending.then(subscribeNow);

    return () => {
      active = false;
      if (catchUpTimer !== undefined) clearTimeout(catchUpTimer);
      if (channel !== undefined) void supabase.removeChannel(channel);
    };
  }, []);

  return { snapshot, status, lastEventAt };
}
