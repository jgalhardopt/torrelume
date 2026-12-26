"use client";

/**
 * The one place a tag is renamed, recoloured or deleted (/settings).
 *
 * Every row shows how many projects wear the tag, because that number is the only warning a
 * delete gets: `project_tags` cascades (docs/01 §9.3), so removing a tag silently unlinks it
 * from every project at once. The delete is therefore two-step — the button arms, a second
 * click confirms — and only the confirmation wears `--color-danger` (docs/03 §1).
 *
 * The slug is not editable: it is the handle in `?tag=<slug>`, and rewriting it would break
 * links already shared (see `updateTag` in `src/actions/tags.ts`).
 */
import { tr } from "@/i18n/work";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteTag, updateTag } from "@/actions/tags";
import { BUTTON, BUTTON_DANGER, BUTTON_QUIET, EmptyState, FIELD } from "@/components/ui";
import type { ProjectTagRow, TagRow } from "@/lib/data/types";
import { safeAction } from "@/lib/safe-action";
import { TagChip } from "./TagChip";
import { TAG_COLOURS, TAG_COLOUR_LABEL, type TagColour } from "./tag-colour";

export type TagManagerProps = {
  readonly tags: readonly TagRow[];
  readonly projectTags: readonly ProjectTagRow[];
};

export function TagManager({ tags, projectTags }: TagManagerProps) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [, startTransition] = useTransition();

  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const link of projectTags) counts.set(link.tag_id, (counts.get(link.tag_id) ?? 0) + 1);
    return counts;
  }, [projectTags]);

  const run = (
    tagId: string,
    work: () => Promise<{ ok: boolean; error?: { message: string } }>,
  ) => {
    setBusyId(tagId);
    setError(null);
    startTransition(async () => {
      const result = await safeAction(work);
      setBusyId(null);
      if (!result.ok) {
        setError(result.error?.message ?? tr("Could not save the tag."));
        return;
      }
      // The colour select is controlled by the server row, so without a refresh it
      // snapped back to the old colour and a deleted row stayed on screen.
      setDrafts((current) => {
        const next = { ...current };
        delete next[tagId];
        return next;
      });
      router.refresh();
    });
  };

  const rename = (tag: TagRow): void => {
    const name = (drafts[tag.id] ?? tag.name).trim();
    if (name.length === 0 || name === tag.name) return;
    run(tag.id, () => updateTag(tag.id, { name }));
  };

  return (
    <section data-testid="tag-manager" className="panel rounded-panel p-4 sm:p-6">
      <h2 className="text-text text-base font-semibold">{tr("Tags")}</h2>
      <p className="text-text-muted mt-1 max-w-prose text-sm leading-relaxed">
        {tr(
          "Tags group projects on the canvas. Deleting a tag removes it from every project that uses it.",
        )}
      </p>

      {tags.length === 0 ? (
        <EmptyState
          title={tr("No tags yet")}
          description={tr("Create the first one in a project's panel, on the canvas.")}
        />
      ) : null}

      <ul className="mt-4 flex flex-col gap-2">
        {tags.map((tag) => {
          const count = usage.get(tag.id) ?? 0;
          const busy = busyId === tag.id;

          return (
            <li
              key={tag.id}
              data-testid="tag-manager-row"
              data-tag-slug={tag.slug}
              className="border-border rounded-control flex flex-wrap items-center gap-2 border px-2 py-2 max-sm:flex-col max-sm:items-stretch"
            >
              <TagChip tag={tag} />

              <label className="sr-only" htmlFor={`tag-name-${tag.id}`}>
                {tr("Name of tag {name}", { name: tag.name })}
              </label>
              <input
                id={`tag-name-${tag.id}`}
                value={drafts[tag.id] ?? tag.name}
                maxLength={40}
                disabled={busy}
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, [tag.id]: event.target.value }))
                }
                onBlur={() => rename(tag)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  rename(tag);
                }}
                className={`${FIELD} min-w-0 flex-1 sm:w-auto`}
              />

              <label className="sr-only" htmlFor={`tag-colour-${tag.id}`}>
                {tr("Color of tag {name}", { name: tag.name })}
              </label>
              <select
                id={`tag-colour-${tag.id}`}
                value={tag.colour}
                disabled={busy}
                onChange={(event) =>
                  run(tag.id, () => updateTag(tag.id, { colour: event.target.value as TagColour }))
                }
                className={`${FIELD} sm:w-auto`}
              >
                {TAG_COLOURS.map((colour) => (
                  <option key={colour} value={colour}>
                    {TAG_COLOUR_LABEL[colour]}
                  </option>
                ))}
              </select>

              <span className="label tabular-nums whitespace-nowrap" data-testid="tag-usage">
                {count} {count === 1 ? tr("project") : tr("projects")}
              </span>

              {armedId === tag.id ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setArmedId(null);
                      run(tag.id, () => deleteTag(tag.id));
                    }}
                    className={BUTTON_DANGER}
                  >
                    {tr("Confirm")}
                  </button>
                  <button type="button" onClick={() => setArmedId(null)} className={BUTTON_QUIET}>
                    {tr("Cancel")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setArmedId(tag.id)}
                  className={BUTTON}
                  aria-label={tr("Delete {name}", { name: tag.name })}
                >
                  {tr("Delete")}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {error === null ? null : (
        <p role="alert" className="text-terracotta mt-3 text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
