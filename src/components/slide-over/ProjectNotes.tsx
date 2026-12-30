"use client";

/**
 * The project's `context_md` ("what the project is") and `goals_md` ("what done looks
 * like"), docs/01 §3. View mode renders them through the in-house Markdown renderer
 * (`src/lib/markdown`, no `dangerouslySetInnerHTML`); the pencil turns one section into a
 * textarea. Saving is optimistic: the panel swaps the text in before the round trip.
 */
import { tr } from "@/i18n/work";
import { useId, useState } from "react";
import { useViewer } from "@/components/people/viewer-context";
import { Markdown } from "@/lib/markdown";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx, FIELD, SectionLabel } from "@/components/ui";

type NoteField = "context_md" | "goals_md";

export interface ProjectNotesProps {
  contextMd: string;
  goalsMd: string;
  pending?: boolean;
  readOnly?: boolean;
  /** Resolves `true` when the save landed — the editor only closes on success. */
  onSave: (notes: { context_md?: string; goals_md?: string }) => Promise<boolean>;
}

interface NoteSectionProps {
  title: string;
  field: NoteField;
  value: string;
  emptyHint: string;
  pending: boolean;
  readOnly: boolean;
  onSave: (notes: { context_md?: string; goals_md?: string }) => Promise<boolean>;
}

function NoteSection({
  title,
  field,
  value,
  emptyHint,
  pending,
  readOnly,
  onSave,
}: NoteSectionProps) {
  const viewer = useViewer();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const id = useId();

  // A Realtime patch (or another session) can move the text under an open editor; the draft
  // only follows the server while the editor is closed. Adjusted during render rather than in
  // an effect (the pattern `useLiveGraph` and `CanvasView` already use): an effect would paint
  // the stale text once before correcting it.
  const [renderedValue, setRenderedValue] = useState(value);
  if (renderedValue !== value) {
    setRenderedValue(value);
    if (!editing) setDraft(value);
  }

  if (editing) {
    return (
      <section className="space-y-2">
        <SectionLabel as="h3" id={`${id}-title`}>
          {title}
        </SectionLabel>
        <textarea
          aria-labelledby={`${id}-title`}
          className={cx(FIELD, "min-h-28 resize-y")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex gap-2">
          <button
            type="button"
            className={BUTTON_PRIMARY}
            disabled={pending}
            onClick={() => {
              // The editor stays open until the save actually landed; closing it on a
              // failed write discarded the typed draft with nothing shown near the field.
              if (draft !== value) {
                void onSave({ [field]: draft }).then((ok) => {
                  if (ok) setEditing(false);
                });
              } else {
                setEditing(false);
              }
            }}
          >
            {tr("Save")}
          </button>
          <button
            type="button"
            className={BUTTON}
            onClick={() => {
              setDraft(value);
              setEditing(false);
            }}
          >
            {tr("Cancel")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3">{title}</SectionLabel>
        {readOnly ? null : (
          <button
            type="button"
            className={BUTTON_QUIET}
            aria-label={tr("Edit {value}", { value: title.toLowerCase() })}
            onClick={() => setEditing(true)}
          >
            {tr("Edit")}
          </button>
        )}
      </div>
      <Markdown
        source={value}
        // A lead may write here, and nothing says who did: with other people around, say where links go.
        linkHosts={Object.keys(viewer.names ?? {}).length > 0}
        empty={<p className="text-text-muted text-sm">{emptyHint}</p>}
      />
    </section>
  );
}

export function ProjectNotes({
  contextMd,
  goalsMd,
  pending = false,
  readOnly = false,
  onSave,
}: ProjectNotesProps) {
  return (
    <div className="space-y-6" data-testid="project-notes">
      <NoteSection
        title={tr("Context")}
        field="context_md"
        value={contextMd}
        emptyHint={
          readOnly
            ? tr("No context yet.")
            : tr("No context yet. Use Edit to describe what this project is and who it is for.")
        }
        pending={pending}
        readOnly={readOnly}
        onSave={onSave}
      />
      <NoteSection
        title={tr("Goals")}
        field="goals_md"
        value={goalsMd}
        emptyHint={
          readOnly
            ? tr("No goals yet.")
            : tr("No goals yet. Use Edit to say what the project looks like when it is done.")
        }
        pending={pending}
        readOnly={readOnly}
        onSave={onSave}
      />
    </div>
  );
}
