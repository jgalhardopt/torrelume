"use client";

/**
 * Assign tags to one project, and create a new one without leaving the panel.
 *
 * Mounted by the slide-over (`<TagPicker projectId={…} tags={snapshot.tags}
 * projectTags={snapshot.projectTags} />`), so the rows always come from the live snapshot and
 * a tag created here shows up on the canvas over Realtime rather than after a refetch.
 *
 * Toggling is optimistic: `setProjectTags` receives the whole desired set (it diffs
 * server-side), the local override paints immediately, and the override is retired as soon as
 * the snapshot agrees with it — the same "pending vs. server" shape the canvas uses for a
 * dragged cloud. A rejected write restores the previous set and says why.
 */
import { tr } from "@/i18n/work";
import { useMemo, useState, useTransition } from "react";
import { createTag, setProjectTags } from "@/actions/tags";
import { BUTTON, BUTTON_PRIMARY, cx, FIELD, SectionLabel } from "@/components/ui";
import type { ProjectTagRow, TagRow } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { TAG_CHIP_BASE } from "./TagChip";
import {
  TAG_CHIP_CLASS,
  TAG_COLOURS,
  TAG_COLOUR_LABEL,
  tagColour,
  type TagColour,
} from "./tag-colour";

export type TagPickerProps = {
  readonly projectId: string;
  readonly tags: readonly TagRow[];
  readonly projectTags: readonly ProjectTagRow[];
};

const OFF = "border-border text-text-muted hover:text-text";

export function TagPicker({ projectId, tags, projectTags }: TagPickerProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [override, setOverride] = useState<ReadonlySet<string> | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftColour, setDraftColour] = useState<TagColour>("teal");

  const serverIds = useMemo(
    () =>
      new Set(
        projectTags.filter((link) => link.project_id === projectId).map((link) => link.tag_id),
      ),
    [projectTags, projectId],
  );

  // The override is dropped the moment the server agrees, so a stale one can never pin a chip.
  const sameAsServer =
    override !== null &&
    override.size === serverIds.size &&
    [...override].every((id) => serverIds.has(id));
  if (sameAsServer) setOverride(null);

  const assigned = override ?? serverIds;

  const commit = (next: ReadonlySet<string>): void => {
    setOverride(next);
    setError(null);
    startTransition(async () => {
      const result = await safeAction(() => setProjectTags(projectId, [...next]));
      if (!result.ok) {
        setOverride(null);
        setError(result.error.message);
      }
    });
  };

  const toggle = (tagId: string): void => {
    const next = new Set(assigned);
    if (!next.delete(tagId)) next.add(tagId);
    commit(next);
  };

  const create = (): void => {
    const name = draftName.trim();
    if (name.length === 0) return;
    setError(null);

    startTransition(async () => {
      const created = await safeAction(() => createTag({ name, colour: draftColour }));
      if (!created.ok) {
        setError(created.error.message);
        return;
      }
      setDraftName("");
      const next = new Set(assigned);
      next.add(created.id);
      setOverride(next);
      const linked = await safeAction(() => setProjectTags(projectId, [...next]));
      if (!linked.ok) {
        setOverride(null);
        setError(linked.error.message);
      }
    });
  };

  return (
    <section data-testid="tag-picker" aria-busy={pending}>
      <SectionLabel as="h3" id="tag-picker-label" className="mb-2">
        {tr("Tags")}
      </SectionLabel>

      <div role="group" aria-labelledby="tag-picker-label" className="flex flex-wrap gap-2">
        {tags.length === 0 ? (
          <p className="text-text-muted text-sm">
            {tr("No tags yet. Create the first one below; tags group projects on the canvas.")}
          </p>
        ) : null}

        {tags.map((tag) => {
          const on = assigned.has(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              aria-pressed={on}
              disabled={pending}
              onClick={() => toggle(tag.id)}
              // 32 px, 44 px under a finger (`control-sm`). On = the tag's
              // own filled colour, off = outlined; the check mark says "on" without colour.
              className={cx(
                TAG_CHIP_BASE,
                "control-sm focus-visible:ring-teal cursor-pointer whitespace-nowrap outline-none transition-colors focus-visible:ring-2 disabled:opacity-50",
                on ? TAG_CHIP_CLASS[tagColour(tag.colour)] : OFF,
              )}
            >
              {on ? <span aria-hidden="true">✓</span> : null}
              {tag.name}
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="tag-picker-name">
          {tr("New tag")}
        </label>
        <input
          id="tag-picker-name"
          value={draftName}
          maxLength={40}
          placeholder={tr("New tag…")}
          disabled={pending}
          onChange={(event) => setDraftName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            create();
          }}
          className={cx(FIELD, "min-w-0 flex-1")}
        />

        <label className="sr-only" htmlFor="tag-picker-colour">
          {tr("New tag color")}
        </label>
        <select
          id="tag-picker-colour"
          value={draftColour}
          disabled={pending}
          onChange={(event) => setDraftColour(event.target.value as TagColour)}
          className={cx(FIELD, "max-w-max")}
        >
          {TAG_COLOURS.map((colour) => (
            <option key={colour} value={colour}>
              {TAG_COLOUR_LABEL[colour]}
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={pending || draftName.trim().length === 0}
          onClick={create}
          className={draftName.trim().length === 0 ? BUTTON : BUTTON_PRIMARY}
        >
          {tr("Create")}
        </button>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-terracotta mt-2 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
