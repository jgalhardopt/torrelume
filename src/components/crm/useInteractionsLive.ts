"use client";

/**
 * ADR-0027 A3 — a project's "Conversas" follow the conversations Atlas logs from
 * Telegram without a reload. Migration 112 put `interactions` on the Realtime publication; RLS
 * applies there too, so only the owner's session receives the rows.
 *
 * The change only says "read again": the list is re-read through the same server action, so the
 * people, the project and both summaries come exactly as on a first load. Atlas writes the
 * conversation, then its people, then (maybe) the follow-up link, so the reads are debounced:
 * one refresh after the burst instead of one showing the call with nobody on it.
 */
import { useEffect, useRef } from "react";

import { flags } from "@/lib/flags";
import { createClient } from "@/lib/supabase/client";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";

/** Long enough for the people and the task link to land after the INSERT. */
export const LIVE_DEBOUNCE_MS = 800;

/** Subscribes to one project's conversations; returns the unsubscribe. */
export type LiveSubscribe = (projectId: string, onChange: () => void) => () => void;

export const subscribeProjectInteractions: LiveSubscribe = (projectId, onChange) => {
  if (!flags.realtime) return () => undefined;
  let supabase: ReturnType<typeof createClient>;
  try {
    supabase = createClient();
  } catch {
    // No browser client (missing env, a test): the list still works, it just does not follow.
    return () => undefined;
  }
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let channel: ReturnType<typeof supabase.channel> | undefined;
  const schedule = (): void => {
    if (!active) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (active) onChange();
    }, LIVE_DEBOUNCE_MS);
  };
  const filter = `project_id=eq.${projectId}`;
  const subscribeNow = (): void => {
    if (!active) return;
    channel = supabase
      .channel(realtimeTopic(`torrelume:conversas:${projectId}`))
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "interactions", filter },
        schedule,
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "interactions", filter },
        schedule,
      )
      .subscribe();
  };
  const auth = ensureRealtimeAuth(supabase);
  if (auth === null) subscribeNow();
  else void auth.then(subscribeNow);
  return () => {
    active = false;
    if (timer !== undefined) clearTimeout(timer);
    if (channel !== undefined) void supabase.removeChannel(channel);
  };
};

/** Calls `onChange` (debounced) whenever a conversation of `projectId` is written. */
export function useInteractionsLive(
  projectId: string,
  onChange: () => void,
  subscribe: LiveSubscribe = subscribeProjectInteractions,
): void {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  }, [onChange]);
  useEffect(() => subscribe(projectId, () => latest.current()), [projectId, subscribe]);
}
