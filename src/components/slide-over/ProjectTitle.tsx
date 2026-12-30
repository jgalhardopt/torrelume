"use client";

/**
 * The project's name in the panel header, editable in place.
 *
 * "Renomear" turns the heading into a field: Enter or "Guardar" saves, Escape or "Cancelar"
 * puts the name back. The new name is shown at once (optimistic) and the field only closes when
 * the write landed, the same rule as the notes editor. Escape inside the field is
 * kept from the panel, so it cancels the rename instead of closing the whole panel.
 */
import { tr } from "@/i18n/work";
import { useId, useState, type FormEvent, type KeyboardEvent } from "react";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx, FIELD } from "@/components/ui";

export const PROJECT_NAME_MAX = 200;

export interface ProjectTitleProps {
  readonly name: string;
  /** Resolves `true` when the rename landed. */
  readonly onRename: (name: string) => Promise<boolean>;
  readonly readOnly?: boolean;
}

export function ProjectTitle({ name, onRename, readOnly = false }: ProjectTitleProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  /** The name just saved, shown until the snapshot carries it (or the write failed). */
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const id = useId();

  // The server (or Realtime) caught up: drop the optimistic copy. Adjusted during render, the
  // pattern `ProjectNotes` uses, so the stale name is never painted once more.
  const [renderedName, setRenderedName] = useState(name);
  if (renderedName !== name) {
    setRenderedName(name);
    if (optimistic !== null && optimistic === name) setOptimistic(null);
    if (!editing) setDraft(name);
  }

  const shown = optimistic ?? name;
  const trimmed = draft.trim();

  const cancel = (): void => {
    setDraft(shown);
    setEditing(false);
  };

  const submit = (event?: FormEvent): void => {
    event?.preventDefault();
    if (saving) return;
    if (trimmed.length === 0) return;
    if (trimmed === shown) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setOptimistic(trimmed);
    void onRename(trimmed).then((ok) => {
      setSaving(false);
      if (ok) {
        setEditing(false);
      } else {
        setOptimistic(null);
      }
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      // Keep the panel's own Escape (a window listener) from closing the panel.
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      cancel();
    }
  };

  if (editing) {
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={submit}
        data-testid="project-rename"
      >
        <label htmlFor={`${id}-name`} className="sr-only">
          {tr("Project name")}
        </label>
        <input
          id={`${id}-name`}
          // The field replaces the heading the user just asked to change: focusing it is the point.
          autoFocus
          className={cx(FIELD, "min-w-0 flex-1 text-base font-semibold")}
          value={draft}
          maxLength={PROJECT_NAME_MAX}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          aria-invalid={trimmed.length === 0 || undefined}
        />
        <button type="submit" className={BUTTON_PRIMARY} disabled={saving || trimmed.length === 0}>
          {tr("Save")}
        </button>
        <button type="button" className={BUTTON} onClick={cancel} disabled={saving}>
          {tr("Cancel")}
        </button>
      </form>
    );
  }

  return (
    <div className="flex min-w-0 items-start gap-1">
      {/* Titles wrap, never truncate. */}
      <h2 className="text-text min-w-0 text-xl font-semibold wrap-anywhere">{shown}</h2>
      {readOnly ? null : (
        <button
          type="button"
          className={cx(BUTTON_QUIET, "px-2")}
          aria-label={tr("Rename project {shown}", { shown })}
          title={tr("Rename")}
          data-testid="project-rename-button"
          onClick={() => {
            setDraft(shown);
            setEditing(true);
          }}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none">
            <path
              d="M11.3 2.3a1.5 1.5 0 0 1 2.1 2.1L5.6 12.2l-2.9.8.8-2.9 7.8-7.8Z"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </div>
  );
}
