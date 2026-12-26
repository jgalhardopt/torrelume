"use client";

/**
 * The notes half of the guest page (docs/02 §5.1).
 *
 * A link lets an AI agent or a person add and edit notes for a limited time, such as three
 * hours. The agent half is a `curl` against
 * `/api/share/<token>/notes`; this is the same four routes for a human, in a browser, with no
 * account and no Supabase session — the token in the URL is the whole credential.
 *
 * Server-rendered notes arrive as props (the page already loaded them with the service role), so
 * the list is readable before this component hydrates and works with JavaScript off. Only writing
 * needs the client, and a write is a plain `fetch` with `referrerPolicy: "no-referrer"` — the
 * same rule the task rows follow, so the token never leaves in a `Referer` header (docs/00 §6).
 *
 * A guest may now say who they are: an optional name, typed once and kept in
 * `localStorage` on this browser (`torrelume.share.author`), sent as `author` when creating a note and
 * as `X-Author` on every other request. The server decides ownership from that name (or from
 * `X-Agent-Name`, for an agent) — the DTO's `mine` is the answer, never computed here. The initial,
 * server-rendered list is necessarily anonymous (the server cannot read this browser's storage),
 * so once a stored name is found the list is refetched once to pick up the correct `mine`/`author`
 * for every note, including ones written earlier under that same name.
 */
import { tr } from "@/i18n/pages";
import { useEffect, useState, type KeyboardEvent } from "react";

import {
  AUTHOR_HEADER,
  AUTHOR_NAME_MAX,
  NOTE_BODY_MAX,
  type NoteCategory,
  type ShareNote,
  type ShareNotesListResponse,
} from "@/lib/contracts";
import { Markdown } from "@/lib/markdown";
import {
  CATEGORY_LABEL,
  CATEGORY_TEXT,
  NOTE_CATEGORIES,
  typedAuthorLabel,
} from "@/components/notes/category";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  cx,
  EmptyState,
  FIELD,
  FIELD_LABEL,
  MetaGroup,
  MetaText,
} from "@/components/ui";
import { DictationButton } from "@/components/notes/DictationButton";
import { formatNoteTimestamp, parseTagsInput } from "@/lib/notes/format";

export interface GuestNotesProps {
  readonly token: string;
  readonly notes: readonly ShareNote[];
  /** The server's instant, so the first render's "5 min ago" cannot mismatch on hydration. */
  readonly now: number;
}

/**
 * How much of the list is drawn at once. The page renders on the server for anyone who holds the
 * link, and 200 notes of 20,000 characters each are too much work for one request: the newest ones
 * come first and a button brings the rest.
 */
const NOTES_STEP = 30;
const NOTES_STEP_CHARS = 100_000;

/** The newest notes that fit in `steps` pages of the budget, always at least one. */
export function visibleNoteCount(notes: readonly ShareNote[], steps: number): number {
  let characters = 0;
  let count = 0;
  for (const note of notes) {
    characters += note.body_md.length;
    if (count > 0 && (count >= NOTES_STEP * steps || characters > NOTES_STEP_CHARS * steps)) break;
    count += 1;
  }
  return count;
}

/** Per-browser, never sent anywhere but this link's own routes — see the module doc. */
const AUTHOR_STORAGE_KEY = "torrelume.share.author";

function readStoredAuthor(): string {
  try {
    return window.localStorage.getItem(AUTHOR_STORAGE_KEY) ?? "";
  } catch {
    // Private mode, a sandboxed iframe, or a full quota — the name still works this session.
    return "";
  }
}

function writeStoredAuthor(value: string): void {
  try {
    if (value.length === 0) window.localStorage.removeItem(AUTHOR_STORAGE_KEY);
    else window.localStorage.setItem(AUTHOR_STORAGE_KEY, value);
  } catch {
    // Same as above: a convenience, never a requirement.
  }
}

export function GuestNotes({ token, notes: initial, now }: GuestNotesProps) {
  const [notes, setNotes] = useState<readonly ShareNote[]>(initial);
  const [author, setAuthor] = useState("");
  const [body, setBody] = useState("");
  const [category, setCategory] = useState<NoteCategory>("note");
  const [tags, setTags] = useState("");
  const [dictated, setDictated] = useState(false);
  const [base, setBase] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [rowPending, setRowPending] = useState<string | null>(null);
  const [steps, setSteps] = useState(1);
  const shown = notes.slice(0, visibleNoteCount(notes, steps));

  function identityHeaders(): Record<string, string> {
    const trimmed = author.trim();
    return trimmed.length === 0 ? {} : { [AUTHOR_HEADER]: trimmed };
  }

  async function refetch(withAuthor: string): Promise<void> {
    try {
      const response = await fetch(`/api/share/${encodeURIComponent(token)}/notes`, {
        referrerPolicy: "no-referrer",
        headers: withAuthor.length === 0 ? {} : { [AUTHOR_HEADER]: withAuthor },
      });
      if (!response.ok) return;
      const payload = (await response.json()) as ShareNotesListResponse;
      setNotes(payload.notes);
    } catch {
      // The server-rendered list stays on screen; a background refresh is a nicety, not a need.
    }
  }

  // The name this browser remembered, read only on mount (never during SSR, so hydration cannot
  // mismatch). A stored name means the server-rendered list was computed anonymously and is now
  // stale for `mine`/`author`, so it is re-read once under the real identity.
  useEffect(() => {
    const stored = readStoredAuthor().trim();
    if (stored.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot identity restore, mirrors DictationButton's capability probe
    setAuthor(stored);
    void refetch(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately once, on mount only
  }, []);

  function handleAuthorChange(value: string): void {
    const next = value.slice(0, AUTHOR_NAME_MAX);
    setAuthor(next);
    writeStoredAuthor(next.trim());
  }

  async function submit(): Promise<void> {
    const trimmed = body.trim();
    if (trimmed.length === 0 || pending) return;

    setError(null);
    setPending(true);
    try {
      const trimmedAuthor = author.trim();
      const response = await fetch(`/api/share/${encodeURIComponent(token)}/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        referrerPolicy: "no-referrer",
        body: JSON.stringify({
          body_md: trimmed,
          category,
          tags: parseTagsInput(tags),
          source: dictated ? "voice" : "text",
          ...(trimmedAuthor.length === 0 ? {} : { author: trimmedAuthor }),
        }),
      });
      if (!response.ok) throw new Error(String(response.status));

      const note = (await response.json()) as ShareNote;
      setNotes((current) => [note, ...current]);
      setBody("");
      setTags("");
      setDictated(false);
    } catch {
      setError(tr("Could not save the note. Try again."));
    } finally {
      setPending(false);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  }

  function startEdit(note: ShareNote): void {
    setError(null);
    setEditingId(note.id);
    setEditBody(note.body_md);
  }

  function cancelEdit(): void {
    setEditingId(null);
    setEditBody("");
  }

  async function saveEdit(id: string): Promise<void> {
    const trimmed = editBody.trim();
    if (trimmed.length === 0 || rowPending !== null) return;

    setError(null);
    setRowPending(id);
    try {
      const response = await fetch(`/api/share/${encodeURIComponent(token)}/notes/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...identityHeaders() },
        referrerPolicy: "no-referrer",
        body: JSON.stringify({ body_md: trimmed }),
      });
      if (!response.ok) throw new Error(String(response.status));

      const updated = (await response.json()) as ShareNote;
      setNotes((current) => current.map((entry) => (entry.id === id ? updated : entry)));
      setEditingId(null);
      setEditBody("");
    } catch {
      setError(tr("Could not save the edit. Try again."));
    } finally {
      setRowPending(null);
    }
  }

  async function remove(id: string): Promise<void> {
    if (rowPending !== null) return;

    setError(null);
    setRowPending(id);
    try {
      const response = await fetch(`/api/share/${encodeURIComponent(token)}/notes/${id}`, {
        method: "DELETE",
        headers: identityHeaders(),
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error(String(response.status));

      setNotes((current) => current.filter((entry) => entry.id !== id));
      setConfirmingId(null);
    } catch {
      setError(tr("Could not delete the note. Try again."));
    } finally {
      setRowPending(null);
    }
  }

  return (
    <section data-testid="guest-notes" className="mt-10">
      <h2 className="text-text text-xl font-semibold">{tr("Notes")}</h2>
      <p className="text-text-muted mt-1 text-sm">
        {tr("Visible to whoever manages the project. Write down what was decided.")}
      </p>

      <div className="border-border rounded-panel mt-3 border bg-surface p-4">
        <label className={FIELD_LABEL} htmlFor="guest-note-author">
          {tr("Your name (optional)")}
        </label>
        <input
          id="guest-note-author"
          data-testid="guest-note-author"
          value={author}
          maxLength={AUTHOR_NAME_MAX}
          autoComplete="name"
          placeholder={tr("E.g. Maria")}
          onChange={(event) => handleAuthorChange(event.target.value)}
          className={FIELD}
        />
        <p className="text-text-muted mt-1 text-xs">
          {tr("Saved on this device, so you can edit your notes later.")}
        </p>

        <label className={`${FIELD_LABEL} mt-3`} htmlFor="guest-note-body">
          {tr("New note")}
        </label>
        <textarea
          id="guest-note-body"
          value={body}
          maxLength={NOTE_BODY_MAX}
          rows={4}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={handleKeyDown}
          className={FIELD}
        />

        <div className="mt-3 flex flex-wrap gap-3">
          <div className="min-w-[8rem] flex-1">
            <label className={FIELD_LABEL} htmlFor="guest-note-category">
              {tr("Category")}
            </label>
            <select
              id="guest-note-category"
              value={category}
              onChange={(event) => setCategory(event.target.value as NoteCategory)}
              className={FIELD}
            >
              {NOTE_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {CATEGORY_LABEL[value]}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-[8rem] flex-1">
            <label className={FIELD_LABEL} htmlFor="guest-note-tags">
              {tr("Tags")}
            </label>
            <input
              id="guest-note-tags"
              value={tags}
              maxLength={240}
              autoComplete="off"
              placeholder={tr("infra, client")}
              onChange={(event) => setTags(event.target.value)}
              className={FIELD}
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void submit()}
            disabled={pending || body.trim().length === 0}
            data-testid="guest-note-submit"
            className={`${BUTTON_PRIMARY} flex-1`}
          >
            {pending ? tr("Saving…") : tr("Save note")}
          </button>

          <DictationButton
            disabled={pending}
            onStart={() => {
              setBase(body.length === 0 || body.endsWith(" ") ? body : `${body} `);
              setDictated(true);
            }}
            onChunk={(chunk) => setBody(`${base}${chunk.final}${chunk.interim}`)}
          />
        </div>

        {error === null ? null : (
          <p role="alert" className="text-terracotta mt-2 text-sm">
            {error}
          </p>
        )}
      </div>

      {notes.length === 0 ? (
        <EmptyState
          className="mt-4"
          title={tr("No notes on this project yet")}
          description={tr(
            "Write the first one in the box above; whoever manages the project sees it right away.",
          )}
        />
      ) : (
        <ul className="mt-4 space-y-3" data-testid="guest-note-list">
          {shown.map((note) => {
            const stamp = formatNoteTimestamp(note.created_at, now);
            const editing = editingId === note.id;
            const busy = rowPending === note.id;
            return (
              <li
                key={note.id}
                data-testid="guest-note"
                data-mine={note.mine}
                className="border-border rounded-panel border bg-surface p-4"
              >
                <MetaGroup>
                  <time dateTime={note.created_at} title={stamp.absolute}>
                    {stamp.relative}
                  </time>
                  <span className={CATEGORY_TEXT[note.category]}>
                    {CATEGORY_LABEL[note.category]}
                  </span>
                  {note.tags.map((tag) => (
                    <span key={tag}>#{tag}</span>
                  ))}
                  {note.mine && (
                    <span data-testid="guest-note-mine" className="text-teal">
                      {tr("You")}
                    </span>
                  )}
                  <MetaText className="ml-auto">
                    {note.author === null
                      ? tr("anonymous")
                      : typedAuthorLabel(note.author_kind, note.author)}
                  </MetaText>
                </MetaGroup>

                {editing ? (
                  <div className="mt-2 space-y-2">
                    <textarea
                      aria-label={tr("Edit note")}
                      value={editBody}
                      maxLength={NOTE_BODY_MAX}
                      rows={3}
                      onChange={(event) => setEditBody(event.target.value)}
                      className={FIELD}
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void saveEdit(note.id)}
                        disabled={busy || editBody.trim().length === 0}
                        data-testid="guest-note-save"
                        className={BUTTON_PRIMARY}
                      >
                        {tr("Save")}
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        disabled={busy}
                        data-testid="guest-note-cancel"
                        className={BUTTON}
                      >
                        {tr("Cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <Markdown source={note.body_md} className="text-text mt-2" />
                )}

                {note.mine && !editing && (
                  <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEdit(note)}
                      disabled={busy}
                      aria-label={tr("Edit note")}
                      data-testid="guest-note-edit"
                      className={BUTTON}
                    >
                      {tr("Edit")}
                    </button>
                    {confirmingId === note.id ? (
                      <button
                        type="button"
                        onClick={() => void remove(note.id)}
                        disabled={busy}
                        aria-label={tr("Confirm note deletion")}
                        data-testid="guest-note-delete-confirm"
                        className={BUTTON_DANGER}
                      >
                        {tr("Confirm")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmingId(note.id)}
                        disabled={busy}
                        aria-label={tr("Delete note")}
                        data-testid="guest-note-delete"
                        className={BUTTON}
                      >
                        {tr("Delete")}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.length === notes.length ? null : (
        <button
          type="button"
          className={cx(BUTTON, "mt-3 w-full")}
          onClick={() => setSteps((current) => current + 1)}
        >
          {tr("Show older notes ({count})", { count: notes.length - shown.length })}
        </button>
      )}
    </section>
  );
}
