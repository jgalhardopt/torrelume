"use client";

/**
 * The "Notas" section of a project's slide-over (docs/01 §9.10, the UI half).
 *
 * Newest first, which is the one order a note list is ever read in. The section loads its own
 * rows through `listNotes` — the same shape `ProjectLinks` uses — rather than through the canvas
 * snapshot, because notes are unbounded per project and only ever read while one panel is open
 * (that is exactly why docs/01 §9.10 keeps them out of `GraphSnapshot`).
 *
 * Filtering is done here, over the rows already loaded, not by re-querying with
 * `listNotes({category, tag})`: the list is capped at 200 rows, a chip has to feel instant, and a
 * server round trip per chip would also race the Realtime channel. The action's filters remain
 * the right tool for a project with more notes than the cap, which is a later problem.
 *
 * Live updates come from `subscribeProjectNotes` (`src/lib/notes/live.ts`), so a note written by
 * an agent through a three-hour share link appears in the open panel without a refresh — the
 * whole point of handing that link to Hermes.
 */
import { tr } from "@/i18n/work";
import { useAccess, useViewer } from "@/components/people/viewer-context";
import { announceFiled, onFiled } from "@/lib/money/filed";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  createNote,
  deleteNote,
  listNotes,
  updateNote,
  type ProjectNoteRow,
} from "@/actions/notes";
import type { NoteCategory } from "@/lib/contracts/share";
import { subscribeProjectNotes } from "@/lib/notes/live";
import { applyNoteChange, type NoteChange } from "@/lib/notes/note-change";
import { safeAction } from "@/lib/safe-action";
import {
  BUTTON,
  BUTTON_QUIET,
  Chip,
  EmptyState,
  ErrorState,
  SectionLabel,
  Skeleton,
} from "@/components/ui";

import { CATEGORY_LABEL, NOTE_CATEGORIES } from "./category";
import { NoteComposer, type NoteDraft } from "./NoteComposer";
import { NoteItem } from "./NoteItem";

/** At most this many changes bridge one read (the oldest go first). */
const MAX_BUFFERED_CHANGES = 200;

export interface NotesPanelProps {
  readonly projectId: string;
  /** Server-rendered first page, when the caller has one. */
  readonly initialNotes?: readonly ProjectNoteRow[];
  /** The notes filed under Money, instead of the project's documents (ADR-0032 D5). */
  readonly money?: boolean;
  /** Opens on the form for a new note. */
  readonly composing?: boolean;
}

export function NotesPanel({
  projectId,
  initialNotes = [],
  money = false,
  composing: startComposing = false,
}: NotesPanelProps) {
  const viewer = useViewer();
  const access = useAccess(projectId);
  const mayWrite = access[money ? "money" : "docs"] === "write";
  // Moving a note between the two takes both rights. Offered once there is somebody to keep it from.
  const mayFile =
    access.docs === "write" &&
    access.money === "write" &&
    (money || viewer.role === "member" || Object.keys(viewer.names ?? {}).length > 0);
  const [notes, setNotes] = useState<readonly ProjectNoteRow[]>(initialNotes);
  const [category, setCategory] = useState<NoteCategory | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [composing, setComposing] = useState(startComposing);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** One instant for every timestamp in this render pass (see `formatNoteTimestamp`). */
  const [now, setNow] = useState<number>(() => Date.now());
  /**
   * The read has its own state: a skeleton until the first answer, and a
   * failed read is an error with a retry, never an empty list. `initialNotes` counts as loaded.
   */
  const [load, setLoad] = useState<"loading" | "ready" | "failed">(
    initialNotes.length > 0 ? "ready" : "loading",
  );

  // The changes delivered while a read is in flight, re-applied on top of its
  // answer (a note that committed after the server's read is not dropped with the old list).
  // One buffer per read, so two reads in flight at once (mount, then the join) each keep theirs;
  // a buffer goes with its read, so nothing is kept past the read it bridges.
  const inFlight = useRef(new Set<NoteChange[]>());
  // Every read is numbered when asked; an answer older than one already on
  // screen is dropped, whatever order the Server Actions come back in.
  const readsAsked = useRef(0);
  const readShown = useRef(0);
  // A buffer is re-applied only while the channel is live: a dropped
  // socket may have missed a delete, and the read then stands alone.
  const live = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    const read = ++readsAsked.current;
    const delivered: NoteChange[] = [];
    inFlight.current.add(delivered);
    let result: Awaited<ReturnType<typeof listNotes>>;
    try {
      result = await safeAction(() => listNotes(projectId, { is_money: money }));
    } finally {
      inFlight.current.delete(delivered);
    }
    if (read < readShown.current) return;
    if (!result.ok) {
      setError(result.error.message);
      setLoad((current) => (current === "ready" ? current : "failed"));
      return;
    }
    readShown.current = read;
    const fresh = result.notes as readonly ProjectNoteRow[];
    setNotes(live.current ? delivered.reduce(applyNoteChange, fresh) : fresh);
    setNow(Date.now());
    setLoad("ready");
  }, [projectId, money]);

  useEffect(() => {
    let live = true;
    void (async () => {
      await refresh();
      if (!live) return;
    })();
    const stop = onFiled(() => void refresh());
    return () => {
      live = false;
      stop();
    };
  }, [refresh]);

  // One channel per open project, filtered server-side, torn down with the panel. Every join reads
  // the notes again: what was written before it was never delivered.
  useEffect(() => {
    const deliver = (change: NoteChange): void => {
      for (const buffer of inFlight.current) {
        buffer.push(change);
        if (buffer.length > MAX_BUFFERED_CHANGES) buffer.shift();
      }
      setNotes((current) => applyNoteChange(current, change));
    };
    return subscribeProjectNotes(projectId, {
      onInsert: (note) => deliver({ kind: "upsert", note }),
      onUpdate: (note) => deliver({ kind: "upsert", note }),
      onDelete: (id) => deliver({ kind: "delete", id }),
      onStatus: (status) => {
        live.current = status === "live";
      },
      onJoin: () => void refresh(),
    });
  }, [projectId, refresh]);

  /** Every write is the same shape: run it, surface its message, reload. */
  const run = useCallback(
    async (
      action: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>,
    ): Promise<string | null> => {
      setError(null);
      setPending(true);
      try {
        const result = await action();
        if (!result.ok) return result.error.message;
        await refresh();
        return null;
      } catch {
        return tr("Could not save the note.");
      } finally {
        setPending(false);
      }
    },
    [refresh],
  );

  const handleCreate = useCallback(
    async (draft: NoteDraft): Promise<string | null> => {
      const message = await run(() =>
        createNote(projectId, {
          body_md: draft.body_md,
          category: draft.category,
          tags: [...draft.tags],
          source: draft.source,
          ...(money ? { is_money: true } : {}),
        }),
      );
      if (message !== null) setError(message);
      return message;
    },
    [projectId, run, money],
  );

  const visible = useMemo(
    () =>
      // Live changes carry every note of the project; one that was just moved belongs to the other list.
      notes.filter(
        (note) =>
          (note.is_money ?? false) === money &&
          (category === null || note.category === category) &&
          (tag === null || note.tags.includes(tag)),
      ),
    [category, money, notes, tag],
  );

  // Only the tags that exist on this project's notes; a filter that can return nothing is noise.
  const tags = useMemo(() => {
    const seen = new Set<string>();
    for (const note of notes) for (const value of note.tags) seen.add(value);
    return [...seen].sort();
  }, [notes]);

  return (
    <section
      data-testid={money ? "project-money-notes" : "project-notes-log"}
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as={money ? "h4" : "h3"}>
          {money
            ? tr("Notes under Money ({count})", { count: visible.length })
            : tr("Notes ({count})", { count: visible.length })}
        </SectionLabel>
        {mayWrite ? (
          <button
            type="button"
            className={BUTTON_QUIET}
            aria-expanded={composing}
            onClick={() => setComposing((open) => !open)}
          >
            {composing ? tr("Close") : tr("New note")}
          </button>
        ) : null}
      </div>

      {composing ? (
        <NoteComposer
          pending={pending}
          autoFocus
          onSubmit={handleCreate}
          onCancel={() => setComposing(false)}
        />
      ) : null}

      {/* The filters only once there is something to filter (nothing empty is rendered). */}
      {money || notes.length === 0 ? null : (
        <div
          role="group"
          aria-label={tr("Filter notes")}
          className="flex flex-wrap gap-2"
          data-testid="note-filters"
        >
          <Chip
            selected={category === null && tag === null}
            onClick={() => {
              setCategory(null);
              setTag(null);
            }}
          >
            {tr("All", undefined, "feminine")}
          </Chip>

          {NOTE_CATEGORIES.map((value) => (
            <Chip
              key={value}
              selected={category === value}
              onClick={() => setCategory((current) => (current === value ? null : value))}
            >
              {CATEGORY_LABEL[value]}
            </Chip>
          ))}

          {tags.map((value) => (
            <Chip
              key={value}
              selected={tag === value}
              onClick={() => setTag((current) => (current === value ? null : value))}
            >
              #{value}
            </Chip>
          ))}
        </div>
      )}

      {error === null || load === "failed" ? null : (
        <p role="alert" data-testid="notes-error" className="text-terracotta text-sm">
          {error}
        </p>
      )}

      {load === "loading" ? (
        <Skeleton lines={3} label={tr("Loading the notes")} />
      ) : load === "failed" ? (
        <ErrorState
          data-testid="notes-error"
          title={tr("Could not read the notes.")}
          description={error ?? tr("Try again.")}
          action={
            <button type="button" className={BUTTON} onClick={() => void refresh()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : visible.length === 0 ? (
        money ? null : notes.length === 0 ? (
          <EmptyState
            title={tr("No notes yet")}
            description={tr(
              "Decisions, meetings, ideas and problems for this project stay here, newest first. Use New note to write or dictate the first one.",
            )}
          />
        ) : (
          <p className="text-text-muted text-sm">{tr("No notes with this filter.")}</p>
        )
      ) : (
        <ul className="divide-border/70 divide-y" data-testid="note-list">
          {visible.map((note) => (
            <NoteItem
              // A note is changed and deleted by whoever wrote it, and by the owner.
              readOnly={
                viewer.role === "member" && (!mayWrite || note.author_profile_id !== viewer.id)
              }
              key={note.id}
              note={note}
              now={now}
              pending={pending}
              onSelectTag={(value) => setTag((current) => (current === value ? null : value))}
              onEdit={(id, patch) => {
                void (async () => {
                  const message = await run(() => updateNote(id, patch));
                  if (message !== null) setError(message);
                })();
              }}
              onFile={
                mayFile
                  ? () => {
                      void run(() => updateNote(note.id, { is_money: !money })).then((message) => {
                        if (message !== null) setError(message);
                        else announceFiled();
                      });
                    }
                  : undefined
              }
              onDelete={(id) => {
                void (async () => {
                  const message = await run(() => deleteNote(id));
                  if (message !== null) setError(message);
                })();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
