"use client";

/**
 * Writing a note on a project, typed or dictated, with a category and tags; it carries its time.
 *
 * One textarea, one category, one tag field, one microphone. `Cmd/Ctrl+Enter` saves, because a
 * note is written mid-thought and reaching for a button loses the next sentence. The timestamp is
 * not a field: `created_at` is the moment it was written, which is the whole point.
 *
 * `source` is decided here and nowhere else — a note whose text arrived through the microphone is
 * stored as `voice` even if the user corrected a word by hand afterwards, because "this was
 * dictated" is a fact about how it was captured (docs/01 §9.10).
 */
import { tr } from "@/i18n/work";
import { useId, useRef, useState, type KeyboardEvent } from "react";

import type { NoteCategory } from "@/lib/contracts/share";
import { parseTagsInput } from "@/lib/notes/format";
import { NOTE_BODY_MAX } from "@/lib/contracts/share";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL as LABEL, Kbd } from "@/components/ui";

import { CATEGORY_LABEL, NOTE_CATEGORIES } from "./category";
import { DictationButton } from "./DictationButton";

export interface NoteDraft {
  readonly body_md: string;
  readonly category: NoteCategory;
  readonly tags: readonly string[];
  readonly source: "text" | "voice";
}

export interface NoteComposerProps {
  readonly pending?: boolean;
  /** Resolves to an error message, or `null` when the note was stored. */
  readonly onSubmit: (draft: NoteDraft) => Promise<string | null>;
  readonly onCancel?: () => void;
  readonly submitLabel?: string;
  readonly autoFocus?: boolean;
}

export function NoteComposer({
  pending = false,
  onSubmit,
  onCancel,
  submitLabel = tr("Save note"),
  autoFocus = false,
}: NoteComposerProps) {
  const ids = useId();
  const [body, setBody] = useState("");
  const [category, setCategory] = useState<NoteCategory>("note");
  const [tags, setTags] = useState("");
  const [dictated, setDictated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** What the textarea held when the microphone was switched on; the stream is appended to it. */
  const baseRef = useRef("");

  const busy = pending || saving;

  async function save(): Promise<void> {
    const trimmed = body.trim();
    if (trimmed.length === 0) {
      setError(tr("The note is empty."));
      return;
    }

    setError(null);
    setSaving(true);
    const message = await onSubmit({
      body_md: trimmed,
      category,
      tags: parseTagsInput(tags),
      source: dictated ? "voice" : "text",
    });
    setSaving(false);

    if (message !== null) {
      setError(message);
      return;
    }
    // Cleared, not closed: the next thought usually follows the one just written.
    setBody("");
    setTags("");
    setDictated(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void save();
    }
  }

  return (
    <form
      data-testid="note-composer"
      aria-label={tr("New note")}
      // A form in the panel, marked by a Teal rail, not a card of its own.
      className="border-teal/50 space-y-3 border-l-2 pl-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div>
        <label className={LABEL} htmlFor={`${ids}-body`}>
          {tr("Note")}
        </label>
        <textarea
          id={`${ids}-body`}
          className={`${FIELD} min-h-24 resize-y sm:min-h-20`}
          value={body}
          maxLength={NOTE_BODY_MAX}
          autoFocus={autoFocus}
          placeholder={tr("What happened, what was decided…")}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className={LABEL} htmlFor={`${ids}-category`}>
            {tr("Category")}
          </label>
          <select
            id={`${ids}-category`}
            className={FIELD}
            value={category}
            onChange={(event) => setCategory(event.target.value as NoteCategory)}
          >
            {NOTE_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {CATEGORY_LABEL[value]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={LABEL} htmlFor={`${ids}-tags`}>
            {tr("Tags")}
          </label>
          <input
            id={`${ids}-tags`}
            className={FIELD}
            value={tags}
            maxLength={240}
            autoComplete="off"
            placeholder={tr("infra, client")}
            onChange={(event) => setTags(event.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : submitLabel}
        </button>

        <DictationButton
          disabled={busy}
          onStart={() => {
            baseRef.current = body.length === 0 || body.endsWith(" ") ? body : `${body} `;
            setDictated(true);
          }}
          onChunk={(chunk) => setBody(`${baseRef.current}${chunk.final}${chunk.interim}`)}
        />

        {onCancel === undefined ? null : (
          <button type="button" className={BUTTON} onClick={onCancel} disabled={busy}>
            {tr("Close")}
          </button>
        )}

        {/* The shortcut as keys (ADR-0022 D5): hidden on touch screens, where there are none. */}
        <span className="text-text-muted ml-auto inline-flex items-center gap-1 text-xs pointer-coarse:hidden">
          <Kbd>⌘</Kbd>
          <span aria-hidden="true">{tr("or")}</span>
          <Kbd>Ctrl</Kbd>
          <span aria-hidden="true">+</span>
          <Kbd>Enter</Kbd>
          <span className="sr-only">{tr("Command or Ctrl and Enter save the note")}</span>
        </span>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {error}
        </p>
      )}
    </form>
  );
}
