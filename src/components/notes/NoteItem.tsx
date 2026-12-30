"use client";

/**
 * One note, as the project panel shows it.
 *
 * Timestamp first (`formatNoteTimestamp`: "há 5 min" with the absolute stamp in the tooltip),
 * then the category and the tags, then the body through the in-house Markdown renderer — never
 * `dangerouslySetInnerHTML`, because half of these notes are written by an agent through a share
 * link (`src/lib/markdown`, the same reasoning as `ProjectNotes`).
 *
 * The author line is display only (docs/01 §9.10) and exists to answer one question: did I write
 * this, or did something else? Edit and delete are the admin's over *every* note, including the
 * ones an agent left — a link may only correct its own, the owner of the project may correct all.
 */
import { tr } from "@/i18n/work";
import { useState } from "react";

import type { NoteCategory } from "@/lib/contracts/share";
import type { ProjectNoteRow } from "@/actions/notes";
import { Markdown } from "@/lib/markdown";
import { formatNoteTimestamp, parseTagsInput } from "@/lib/notes/format";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD,
  MetaGroup,
} from "@/components/ui";

import { CATEGORY_LABEL, CATEGORY_TEXT, NOTE_CATEGORIES, authorLabel } from "./category";

export interface NoteItemProps {
  readonly note: ProjectNoteRow;
  /** Frozen per render pass so a list of thirty notes formats against one instant. */
  readonly now: number;
  readonly pending?: boolean;
  readonly onEdit: (
    id: string,
    patch: { body_md?: string; category?: NoteCategory; tags?: string[] },
  ) => void;
  readonly onDelete: (id: string) => void;
  readonly readOnly?: boolean;
  /** Moves the note under Money, or back under Documents. */
  readonly onFile?: (() => void) | undefined;
  /** Clicking a tag filters the list by it. */
  readonly onSelectTag?: (tag: string) => void;
}

export function NoteItem({
  note,
  now,
  pending = false,
  readOnly = false,
  onFile,
  onEdit,
  onDelete,
  onSelectTag,
}: NoteItemProps) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [body, setBody] = useState(note.body_md);
  const [category, setCategory] = useState<NoteCategory>(note.category);
  const [tags, setTags] = useState(note.tags.join(", "));

  const stamp = formatNoteTimestamp(note.created_at, now);
  const edited = note.updated_at !== note.created_at;

  return (
    // A row of the notes log, divided by a rule, not a card in the panel. The
    // meta line is plain text spaced apart (no " · " joins, no pills): when, what kind, the tags,
    // who, and whether it was dictated or edited.
    <li data-testid="note-item" data-category={note.category} className="space-y-2 py-3">
      <div className="flex items-start justify-between gap-2">
        <MetaGroup className="min-h-8 flex-1 text-xs">
          <time className="tabular-nums" dateTime={note.created_at} title={stamp.absolute}>
            {stamp.relative}
          </time>
          <span
            data-testid="note-category"
            className={cx("font-medium", CATEGORY_TEXT[note.category])}
          >
            {CATEGORY_LABEL[note.category]}
          </span>
          {note.tags.map((tag) =>
            onSelectTag === undefined ? (
              <span key={tag}>#{tag}</span>
            ) : (
              <button
                key={tag}
                type="button"
                title={tr("Filter by #{tag}", { tag })}
                className="touch-hit hover:text-teal focus-visible:ring-teal rounded-[2px] outline-none focus-visible:ring-2"
                onClick={() => onSelectTag(tag)}
              >
                #{tag}
              </button>
            ),
          )}
          <span>{tr("by {note}", { note: authorLabel(note) })}</span>
          {note.source === "voice" ? <span>{tr("dictated")}</span> : null}
          {edited ? <span>{tr("edited")}</span> : null}
        </MetaGroup>
        {editing || readOnly ? null : (
          <div className="-mr-2 flex shrink-0 items-center gap-1">
            <button
              type="button"
              className={cx(BUTTON_QUIET, "control-sm")}
              disabled={pending}
              aria-label={tr("Edit note")}
              onClick={() => setEditing(true)}
            >
              {tr("Edit")}
            </button>
            {onFile === undefined ? null : (
              <button
                type="button"
                className={cx(BUTTON_QUIET, "control-sm")}
                disabled={pending}
                title={
                  note.is_money
                    ? tr("Everybody with Documents will read it")
                    : tr("Only people with Money will read it")
                }
                onClick={onFile}
              >
                {note.is_money ? tr("Move to Documents") : tr("File under Money")}
              </button>
            )}
            {confirming ? (
              <button
                type="button"
                className={cx(BUTTON_DANGER, "control-sm")}
                disabled={pending}
                aria-label={tr("Confirm note deletion")}
                onClick={() => {
                  setConfirming(false);
                  onDelete(note.id);
                }}
              >
                {tr("Confirm")}
              </button>
            ) : (
              <button
                type="button"
                className={cx(BUTTON_QUIET, "control-sm")}
                disabled={pending}
                aria-label={tr("Delete note")}
                onClick={() => setConfirming(true)}
              >
                {tr("Delete")}
              </button>
            )}
          </div>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <textarea
            aria-label={tr("Note body")}
            className={cx(FIELD, "min-h-20 resize-y")}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <select
              aria-label={tr("Note category")}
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
            <input
              aria-label={tr("Note tags")}
              className={FIELD}
              value={tags}
              onChange={(event) => setTags(event.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className={BUTTON_PRIMARY}
              disabled={pending}
              onClick={() => {
                setEditing(false);
                onEdit(note.id, {
                  body_md: body.trim(),
                  category,
                  tags: parseTagsInput(tags),
                });
              }}
            >
              {tr("Save")}
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                setBody(note.body_md);
                setCategory(note.category);
                setTags(note.tags.join(", "));
                setEditing(false);
              }}
            >
              {tr("Cancel")}
            </button>
          </div>
        </div>
      ) : (
        <Markdown
          source={note.body_md}
          className="text-text text-sm"
          // A colleague chooses a link's words: say where it goes.
          linkHosts={note.author_kind === "person"}
        />
      )}
    </li>
  );
}
