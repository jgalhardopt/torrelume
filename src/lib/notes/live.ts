"use client";

/**
 * One Realtime subscription per open project, for `project_notes` (docs/01 §9.10).
 *
 * Deliberately **not** folded into `useLiveGraph`: the graph snapshot is the whole canvas and is
 * patched by one channel, but notes are unbounded per project (a year of meetings is hundreds of
 * rows) and only ever visible while a single project's panel is open. Loading them into the
 * snapshot would make every canvas render pay for text nobody is reading.
 *
 * So the filter is server-side — `project_id=eq.<id>` — and the channel lives and dies with the
 * panel. RLS applies to Realtime, so only the admin session receives a row even though a note may
 * have been written by an agent through a share link.
 */
import type { RealtimeChannel, RealtimePostgresChangesPayload } from "@supabase/supabase-js";

import type { Tables } from "@/lib/db/types";
import { flags } from "@/lib/flags";
import { createClient } from "@/lib/supabase/client";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";

export type ProjectNoteRow = Tables<"project_notes">;

export interface ProjectNotesHandlers {
  onInsert?: (note: ProjectNoteRow) => void;
  onUpdate?: (note: ProjectNoteRow) => void;
  /**
   * The replica identity is the default (the primary key), so a DELETE carries `{ id }` and
   * nothing else — which is all the caller needs to drop the row from its list.
   */
  onDelete?: (id: string) => void;
  onStatus?: (status: "live" | "reconnecting" | "error") => void;
  /**
   * The channel has (re)joined. Notes written before the join (between the
   * panel's read and the join, or while the socket was down) were never delivered: read again.
   */
  onJoin?: () => void;
}

/** A row is only useful once we know it *is* one; `old` on a DELETE is a partial. */
function asNote(value: unknown): ProjectNoteRow | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Partial<ProjectNoteRow>;
  return typeof row.id === "string" && typeof row.project_id === "string"
    ? (row as ProjectNoteRow)
    : null;
}

function deletedId(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const { id } = value as { id?: unknown };
  return typeof id === "string" ? id : null;
}

/**
 * Subscribes to one project's notes and returns the unsubscribe function.
 *
 * ```ts
 * useEffect(() => subscribeProjectNotes(projectId, { onInsert: add }), [projectId]);
 * ```
 *
 * The returned callback is idempotent and safe to call from a React cleanup: it flips a local
 * flag first, so a payload that was already in flight is dropped rather than applied to an
 * unmounted panel.
 */
export function subscribeProjectNotes(
  projectId: string,
  handlers: ProjectNotesHandlers,
): () => void {
  const supabase = createClient();
  let active = true;

  const handle = (payload: RealtimePostgresChangesPayload<ProjectNoteRow>): void => {
    if (!active) return;

    switch (payload.eventType) {
      case "INSERT": {
        const note = asNote(payload.new);
        if (note !== null) handlers.onInsert?.(note);
        return;
      }
      case "UPDATE": {
        const note = asNote(payload.new);
        if (note !== null) handlers.onUpdate?.(note);
        return;
      }
      case "DELETE": {
        const id = deletedId(payload.old);
        if (id !== null) handlers.onDelete?.(id);
        return;
      }
      default:
        return;
    }
  };

  // Realtime is off (the kill switch, the demo): the panel keeps what it loaded and its own edits.
  if (!flags.realtime) return () => undefined;

  let channel: RealtimeChannel | undefined;
  const subscribeNow = (): void => {
    if (!active) return;
    channel = supabase
      // One channel per project, so two panels open in two tabs never share a filter; and one
      // topic per subscription, so a panel closed and reopened never gets the old one.
      .channel(realtimeTopic(`torrelume:notes:${projectId}`))
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "project_notes",
          filter: `project_id=eq.${projectId}`,
        },
        handle,
      )
      .subscribe((status) => {
        if (!active) return;
        switch (status) {
          case "SUBSCRIBED":
            handlers.onStatus?.("live");
            handlers.onJoin?.();
            return;
          case "CHANNEL_ERROR":
            handlers.onStatus?.("error");
            return;
          // supabase-js retries both of these itself; we only report them, never tear down.
          case "TIMED_OUT":
          case "CLOSED":
            handlers.onStatus?.("reconnecting");
            return;
          default:
            return;
        }
      });
  };

  const pending = ensureRealtimeAuth(supabase);
  if (pending === null) subscribeNow();
  else void pending.then(subscribeNow);

  return () => {
    active = false;
    if (channel !== undefined) void supabase.removeChannel(channel);
  };
}
